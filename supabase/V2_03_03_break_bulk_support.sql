-- ============================================================================
-- PharmaMate POS - V2.03.03 Strip / Pack (Break-Bulk) Checkout & Inventory
-- ============================================================================
-- Target: Production Supabase (oguhlmgkkvmnifoclkfl) ONLY.
-- Dependencies: Apply AFTER schema.sql, V2.01, V2.02, V2.02.1, V2.03.01,
--               and V2.03.02.
--
-- SUMMARY OF CHANGES:
--   1. Idempotently ensures the Break-Bulk columns on public.medicines
--      (including additive pack_cost for exact reference pack cost), unit &
--      cost tracking columns on public.sale_items (unit_type, units_deducted,
--      additive cost_total), and exact perpetual acquisition cost columns on
--      public.medicine_batches (additive total_acquisition_cost, cost_remaining)
--      exist without altering any existing numeric(12, 2) column types, dropping
--      constraints, or rewriting historical records.
--   2. Explicitly revokes direct UPDATE on all 7 break-bulk columns (including
--      pack_cost) from public, anon, and authenticated, and extends the
--      defense-in-depth private.protect_medicine_stock_quantity() BEFORE UPDATE
--      trigger to protect stock_quantity, batch_number, expiry_date, archival
--      columns, and all 7 break-bulk columns from unauthorized client updates.
--   3. Adds additive, named CHECK constraints enforcing whole-number tablet
--      conversions (units_per_pack % tablets_per_strip = 0) and positive prices
--      when break_bulk = true.
--   4. Adds public.configure_medicine_break_bulk(...) (8 args, SECURITY DEFINER):
--      - Strict auth.uid() ownership checks & deterministic row locking.
--      - Strict Batch Acquisition Cost Policy (Issue 2):
--          * Already Break-Bulk (break_bulk = true): NEVER modifies
--            medicine_batches.unit_cost on ANY existing batch (neither open nor
--            depleted). Editing p_pack_cost updates ONLY medicines.cost_price
--            as the reference/default cost for future purchases, while open
--            batches update only selling_price = v_tablet_price.
--          * Initial Ordinary -> Break-Bulk conversion (false -> true):
--              - If open stock = 0: updates medicines.cost_price only; depleted
--                historical batches are NEVER modified.
--              - If open stock > 0: converts open batches' unit_cost to
--                round(unit_cost / units_per_pack, 2) ONLY when the original
--                cost basis is unambiguous and verified (all open batches share
--                one positive unit_cost matching p_pack_cost). Rejects missing,
--                zero, mismatched, or multi-cost open batch bases rather than
--                guessing. Depleted batches are NEVER modified.
--      - Refuses disabling Break-Bulk (p_break_bulk = false) while any open
--        tablet stock remains (medicines.stock_quantity > 0 or any batch has
--        quantity_remaining > 0) so existing tablet inventory is never silently
--        reinterpreted as ordinary items/packs.
--   5. Adds public.create_medicine_with_break_bulk(...) (18 args, SECURITY
--      DEFINER) and public.update_medicine_with_break_bulk(...) (21 args,
--      SECURITY DEFINER) so BOTH creating a new Break-Bulk medicine AND
--      converting/editing/disabling an existing Break-Bulk medicine (including
--      metadata, pricing, cost, and optional stock adjustment) execute inside
--      ONE atomic transaction with full rollback on any failure (preserving
--      14-arg public.create_medicine_with_opening_stock untouched).
--   6. Upgrades public.complete_sale (PRESERVING exact 8-arg signature):
--      - Accepts optional unit_type ('item' | 'tablet' | 'strip' | 'pack').
--      - Uses authoritative DB pricing & whole-number tablet multipliers.
--      - Uses cumulative-target rounding across FEFO cross-batch slices so
--        every slice has line_total >= 0 and SUM(line_total) = expected total.
--      - Increments sales.items_count once per customer cart line (not per
--        internal FEFO batch slice).
--      - Preserves all V2.03.02 payment, credit ledger, and idempotency guards.
--   7. Upgrades public.void_sale (PRESERVING exact 2-arg signature) to restore
--      exact units_deducted for Strip/Pack sales and exact quantity for
--      historical 'item' sales (never trusting legacy DEFAULT 1 on 'item' rows)
--      and single-tablet sales, preserving NULL batch_id historical fallback.
--   8. Post-migration DO-block verifies all 8 public RPCs (including 8-arg
--      adjust_medicine_stock), zero client INSERT on public.medicines, zero
--      anon/authenticated UPDATE on all 13 protected columns, zero leaked
--      private privileges, and zero per-user stock drift before COMMIT (any
--      failure rolls back cleanly).
--
-- SAFETY GUARANTEES:
--   * Zero destructive changes or rewrites of historical medicines, batches,
--     sales, sale_items, stock_movements, patients, or credit_payments.
--   * Existing ordinary medicines (break_bulk = false) retain their exact
--     per-item stock_quantity, selling_price, cost_price, and batch unit_cost.
-- ============================================================================

begin;

-- ============================================================================
-- 0. PRE-REQUISITE GUARD (REQUIRE V2.03.01 & V2.03.02)
-- ============================================================================
do $$
begin
  if to_regclass('public.medicine_batches') is null then
    raise exception
      'V2.03.03 aborted: public.medicine_batches is missing. Apply PharmaMate_V2_03_01_batches.sql first.';
  end if;

  if to_regclass('public.credit_payments') is null then
    raise exception
      'V2.03.03 aborted: public.credit_payments is missing. Apply V2_03_02_checkout_payment_validation.sql first.';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname = 'private'
      and p.proname = 'insert_stock_movement' and p.pronargs = 15
  ) then
    raise exception
      'V2.03.03 aborted: 15-arg private.insert_stock_movement is missing.';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname = 'private'
      and p.proname = 'batch_apply_delta' and p.pronargs = 5
  ) then
    raise exception
      'V2.03.03 aborted: 5-arg private.batch_apply_delta is missing.';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname = 'public'
      and p.proname = 'complete_sale' and p.pronargs = 8
  ) then
    raise exception
      'V2.03.03 aborted: 8-arg public.complete_sale is missing. Apply V2_03_02_checkout_payment_validation.sql first.';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname = 'public'
      and p.proname = 'create_medicine_with_opening_stock' and p.pronargs = 14
  ) then
    raise exception
      'V2.03.03 aborted: 14-arg public.create_medicine_with_opening_stock is missing.';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname = 'public'
      and p.proname = 'record_credit_payment' and p.pronargs = 3
  ) then
    raise exception
      'V2.03.03 aborted: 3-arg public.record_credit_payment is missing.';
  end if;
end;
$$;

-- ============================================================================
-- 1. IDEMPOTENT BREAK-BULK COLUMNS, EXPLICIT PRIVILEGE REVOKE & CHECKS
-- Reuses production's existing legacy column names without dropping any
-- existing constraints or rewriting historical sale_items / medicines rows.
-- ============================================================================
alter table public.medicines
  add column if not exists break_bulk boolean not null default false,
  add column if not exists units_per_pack integer,
  add column if not exists tablets_per_strip integer,
  add column if not exists pack_price numeric(12, 2),
  add column if not exists strip_price numeric(12, 2),
  add column if not exists tablet_price numeric(12, 2),
  add column if not exists pack_cost numeric(12, 2);

-- Explicitly revoke direct client UPDATE on all 7 break-bulk columns so only
-- SECURITY DEFINER RPCs (configure_medicine_break_bulk /
-- create_medicine_with_break_bulk / update_medicine_with_break_bulk) may mutate them.
revoke update (
  break_bulk,
  units_per_pack,
  tablets_per_strip,
  pack_price,
  strip_price,
  tablet_price,
  pack_cost
) on table public.medicines from public, anon, authenticated;

-- Additive exact perpetual acquisition cost columns on public.medicine_batches
-- (nullable so historical batches are NEVER rewritten; populated for all new
-- Break-Bulk batches, verified conversions, and restocks so non-even pack cost
-- divisions like GH¢ 10.00 / 30 or GH¢ 20.00 / 60 preserve 100% acquisition cost).
alter table public.medicine_batches
  add column if not exists total_acquisition_cost numeric(14, 2),
  add column if not exists cost_remaining numeric(14, 2);

alter table public.sale_items
  add column if not exists unit_type text not null default 'item',
  add column if not exists units_deducted integer not null default 1,
  add column if not exists cost_total numeric(12, 2);

do $$
declare
  v_bad_medicines bigint;
  v_bad_unit_types bigint;
  v_bad_deducted bigint;
begin
  select count(*) into v_bad_medicines
  from public.medicines
  where break_bulk = true
    and (
      units_per_pack is null
      or units_per_pack <= 0
      or tablets_per_strip is null
      or tablets_per_strip <= 0
      or tablets_per_strip > units_per_pack
      or (units_per_pack % tablets_per_strip) <> 0
      or pack_price is null
      or pack_price <= 0
      or strip_price is null
      or strip_price <= 0
      or tablet_price is null
      or tablet_price <= 0
    );

  if v_bad_medicines > 0 then
    raise exception
      'V2.03.03 aborted: % existing break-bulk medicine(s) have invalid ratios or prices. Reconcile before applying.',
      v_bad_medicines;
  end if;

  select count(*) into v_bad_unit_types
  from public.sale_items
  where unit_type not in ('item', 'tablet', 'strip', 'pack');

  if v_bad_unit_types > 0 then
    raise exception
      'V2.03.03 aborted: % existing sale_items row(s) have an unrecognized unit_type.',
      v_bad_unit_types;
  end if;

  select count(*) into v_bad_deducted
  from public.sale_items
  where units_deducted is null or units_deducted <= 0;

  if v_bad_deducted > 0 then
    raise exception
      'V2.03.03 aborted: % existing sale_items row(s) have non-positive units_deducted.',
      v_bad_deducted;
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class cl on cl.oid = con.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public'
      and cl.relname = 'medicines'
      and con.conname = 'chk_medicines_v20303_break_bulk_ratio'
  ) then
    alter table public.medicines
      add constraint chk_medicines_v20303_break_bulk_ratio
      check (
        (not break_bulk)
        or (
          units_per_pack is not null
          and units_per_pack > 0
          and tablets_per_strip is not null
          and tablets_per_strip > 0
          and tablets_per_strip <= units_per_pack
          and (units_per_pack % tablets_per_strip) = 0
          and pack_price is not null
          and pack_price > 0
          and strip_price is not null
          and strip_price > 0
          and tablet_price is not null
          and tablet_price > 0
        )
      );
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class cl on cl.oid = con.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public'
      and cl.relname = 'sale_items'
      and con.conname = 'chk_sale_items_v20303_unit_type'
  ) then
    alter table public.sale_items
      add constraint chk_sale_items_v20303_unit_type
      check (unit_type in ('item', 'tablet', 'strip', 'pack'));
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class cl on cl.oid = con.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public'
      and cl.relname = 'sale_items'
      and con.conname = 'chk_sale_items_v20303_units_deducted'
  ) then
    alter table public.sale_items
      add constraint chk_sale_items_v20303_units_deducted
      check (units_deducted > 0);
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class cl on cl.oid = con.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public'
      and cl.relname = 'medicines'
      and con.conname = 'chk_medicines_v20303_pack_cost_nonneg'
  ) then
    alter table public.medicines
      add constraint chk_medicines_v20303_pack_cost_nonneg
      check (pack_cost is null or pack_cost >= 0);
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class cl on cl.oid = con.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public'
      and cl.relname = 'medicine_batches'
      and con.conname = 'chk_medicine_batches_v20303_acq_cost_nonneg'
  ) then
    alter table public.medicine_batches
      add constraint chk_medicine_batches_v20303_acq_cost_nonneg
      check (
        (total_acquisition_cost is null or total_acquisition_cost >= 0)
        and (cost_remaining is null or cost_remaining >= 0)
      );
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class cl on cl.oid = con.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public'
      and cl.relname = 'sale_items'
      and con.conname = 'chk_sale_items_v20303_cost_total_nonneg'
  ) then
    alter table public.sale_items
      add constraint chk_sale_items_v20303_cost_total_nonneg
      check (cost_total is null or cost_total >= 0);
  end if;
end;
$$;

-- ============================================================================
-- 1B. EXTEND DEFENSE-IN-DEPTH PROTECTION TRIGGER ON public.medicines
-- Intentionally NOT SECURITY DEFINER so current_user is the real executing
-- role ('authenticated'/'anon' on direct client UPDATE; function owner e.g.
-- 'postgres' inside trusted SECURITY DEFINER RPCs). Guards stock_quantity,
-- batch_number, expiry_date, archival columns, and all 7 break-bulk columns.
-- ============================================================================
create or replace function private.protect_medicine_stock_quantity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.stock_quantity is distinct from old.stock_quantity then
      raise exception
        'Direct updates to stock_quantity are not allowed. Use complete_sale, void_sale, or adjust_medicine_stock so batch totals remain synchronized.';
    end if;

    if new.batch_number is distinct from old.batch_number
       or new.expiry_date is distinct from old.expiry_date
    then
      raise exception
        'Direct updates to batch_number or expiry_date are not allowed. Use Restock (adjust_medicine_stock) so medicine batch summaries remain synchronized.';
    end if;

    if new.is_archived is distinct from old.is_archived
       or new.archived_at is distinct from old.archived_at
       or new.archived_reason is distinct from old.archived_reason
    then
      raise exception
        'Direct updates to medicine archival fields are not allowed. Use archive_medicine or restore_medicine.';
    end if;

    if new.break_bulk is distinct from old.break_bulk
       or new.units_per_pack is distinct from old.units_per_pack
       or new.tablets_per_strip is distinct from old.tablets_per_strip
       or new.pack_price is distinct from old.pack_price
       or new.strip_price is distinct from old.strip_price
       or new.tablet_price is distinct from old.tablet_price
       or new.pack_cost is distinct from old.pack_cost
    then
      raise exception
        'Direct updates to Break-Bulk configuration columns are not allowed. Use configure_medicine_break_bulk.';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function private.protect_medicine_stock_quantity()
  from public, anon, authenticated;

drop trigger if exists trg_medicines_protect_stock_quantity on public.medicines;
create trigger trg_medicines_protect_stock_quantity
  before update on public.medicines
  for each row execute function private.protect_medicine_stock_quantity();

-- ============================================================================
-- 2. DEDICATED SECURITY DEFINER RPC: public.configure_medicine_break_bulk
-- Preserves zero direct INSERT on public.medicines and keeps authenticated
-- column-level UPDATE strictly limited to the existing 10 V2.03.01 metadata
-- columns.
--
-- BATCH ACQUISITION COST & UNIT-OF-MEASURE CONVERSION POLICY (Issue 2 + Final):
--   * Already Break-Bulk (v_med.break_bulk = true):
--       - NEVER modifies medicine_batches.unit_cost, quantity_remaining, or
--         cost pools on ANY existing batch (neither open nor depleted).
--       - Editing p_pack_cost updates ONLY public.medicines.pack_cost and
--         cost_price as the reference/default per-tablet cost for future
--         restocks/purchases.
--       - Updates ONLY selling_price = v_tablet_price on open batches.
--   * Initial Ordinary -> Break-Bulk conversion (v_med.break_bulk = false):
--       - Verifies zero pre-existing drift between medicines.stock_quantity and
--         SUM(medicine_batches.quantity_remaining) before converting.
--       - If open stock = 0: no open batches to convert; depleted history stays
--         completely untouched; updates default medicines.pack_cost/cost_price.
--       - If open stock > 0: converts EVERY open batch atomically from ordinary
--         packs into base tablets (quantity_remaining * p_units_per_pack) ONLY
--         when the original cost basis is known and unambiguous:
--           1. p_pack_cost IS NOT NULL and p_pack_cost > 0
--           2. All open batches share one distinct positive unit_cost
--           3. That open-batch unit_cost equals round(p_pack_cost, 2)
--         Otherwise REJECTS the conversion with a clear explanation rather
--         than guessing or overwriting distinct batch costs.
--       - Preserves the EXACT combined acquisition cost of every converted
--         batch (total_acquisition_cost = cost_remaining = old_packs * pack_cost)
--         without inflating quantity_received or logging 'stock_received'.
--       - Records an explicit 'manual_adjustment' stock movement per converted
--         batch with reference_type = 'unit_conversion' so the audit trail
--         reflects the exact pack-to-tablet expansion without misrepresenting
--         it as newly purchased stock.
--       - Depleted batches (quantity_remaining = 0) are NEVER modified.
--
-- SAFE DISABLING POLICY (M3):
--   * Refuses p_break_bulk = false while medicines.stock_quantity > 0 OR any
--     batch has quantity_remaining > 0 so remaining tablet stock is never
--     silently reinterpreted as ordinary packs/items.
-- ============================================================================
create or replace function public.configure_medicine_break_bulk(
  p_medicine_id uuid,
  p_break_bulk boolean,
  p_units_per_pack integer default null,
  p_tablets_per_strip integer default null,
  p_pack_price numeric default null,
  p_strip_price numeric default null,
  p_tablet_price numeric default null,
  p_pack_cost numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_med public.medicines%rowtype;
  v_updated public.medicines%rowtype;
  v_pack_price numeric(12, 2);
  v_strip_price numeric(12, 2);
  v_tablet_price numeric(12, 2);
  v_pack_cost numeric(12, 2);
  v_tablet_cost numeric(12, 2);
  v_open_stock bigint := 0;
  v_distinct_open_costs integer := 0;
  v_min_open_cost numeric(12, 2) := 0;
  v_max_open_cost numeric(12, 2) := 0;
  v_has_open_batch_cost boolean := false;
  v_convert_open_batch_costs boolean := false;
  v_updated_batches integer := 0;
  v_conv_batch public.medicine_batches%rowtype;
  v_old_packs integer;
  v_new_tablets integer;
  v_batch_delta integer;
  v_exact_batch_cost numeric(14, 2);
  v_delta_res jsonb;
  v_conv_mov_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_medicine_id is null then
    raise exception 'Medicine ID is required.';
  end if;

  if p_break_bulk is null then
    raise exception 'Break-bulk flag is required.';
  end if;

  select * into v_med
  from public.medicines
  where id = p_medicine_id
    and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Medicine not found in this pharmacy.';
  end if;

  perform 1
  from public.medicine_batches
  where medicine_id = p_medicine_id
    and user_id = v_user_id
  order by expiry_date asc, created_at asc, id asc
  for update;

  select
    coalesce(sum(quantity_remaining), 0),
    coalesce(count(distinct round(unit_cost, 2)) filter (where quantity_remaining > 0), 0)::integer,
    coalesce(min(round(unit_cost, 2)) filter (where quantity_remaining > 0), 0),
    coalesce(max(round(unit_cost, 2)) filter (where quantity_remaining > 0), 0),
    coalesce(bool_or(quantity_remaining > 0 and unit_cost > 0), false)
  into
    v_open_stock,
    v_distinct_open_costs,
    v_min_open_cost,
    v_max_open_cost,
    v_has_open_batch_cost
  from public.medicine_batches
  where medicine_id = p_medicine_id
    and user_id = v_user_id;

  -- M3: Safe disabling of Break-Bulk
  if not p_break_bulk then
    if v_med.break_bulk and (v_med.stock_quantity > 0 or v_open_stock > 0) then
      raise exception
        'Cannot disable Break-Bulk while % tablet(s) remain in open stock. Sell or reconcile the remaining tablet stock to 0 first so pack/item pricing and batch costs are not silently reinterpreted.',
        greatest(v_med.stock_quantity::bigint, v_open_stock);
    end if;

    update public.medicines
    set
      break_bulk = false,
      units_per_pack = null,
      tablets_per_strip = null,
      pack_price = null,
      strip_price = null,
      tablet_price = null,
      pack_cost = null
    where id = p_medicine_id
      and user_id = v_user_id
    returning * into v_updated;

    return to_jsonb(v_updated) || jsonb_build_object('updated_open_batches', 0);
  end if;

  if p_units_per_pack is null or p_units_per_pack <= 0 then
    raise exception 'Tablets in 1 Pack (units_per_pack) must be a positive whole number.';
  end if;

  if p_tablets_per_strip is null or p_tablets_per_strip <= 0 then
    raise exception 'Tablets per Strip (tablets_per_strip) must be a positive whole number.';
  end if;

  if p_tablets_per_strip > p_units_per_pack then
    raise exception 'Tablets per Strip (%) cannot exceed Tablets in 1 Pack (%).',
      p_tablets_per_strip, p_units_per_pack;
  end if;

  if (p_units_per_pack % p_tablets_per_strip) <> 0 then
    raise exception 'Tablets in 1 Pack (%) must divide evenly by Tablets per Strip (%) for exact whole-number strip conversion.',
      p_units_per_pack, p_tablets_per_strip;
  end if;

  if p_pack_price is null or p_pack_price = 'NaN'::numeric or p_pack_price <= 0 then
    raise exception 'Pack Price must be greater than zero.';
  end if;
  if round(p_pack_price, 2) <> p_pack_price then
    raise exception 'Pack Price cannot have more than 2 decimal places.';
  end if;

  if p_strip_price is null or p_strip_price = 'NaN'::numeric or p_strip_price <= 0 then
    raise exception 'Strip Price must be greater than zero.';
  end if;
  if round(p_strip_price, 2) <> p_strip_price then
    raise exception 'Strip Price cannot have more than 2 decimal places.';
  end if;

  if p_tablet_price is null or p_tablet_price = 'NaN'::numeric or p_tablet_price <= 0 then
    raise exception 'Tablet Price must be greater than zero.';
  end if;
  if round(p_tablet_price, 2) <> p_tablet_price then
    raise exception 'Tablet Price cannot have more than 2 decimal places.';
  end if;

  v_pack_price := round(p_pack_price, 2);
  v_strip_price := round(p_strip_price, 2);
  v_tablet_price := round(p_tablet_price, 2);

  if p_pack_cost is not null then
    if p_pack_cost = 'NaN'::numeric or p_pack_cost < 0 then
      raise exception 'Pack Cost Price cannot be negative.';
    end if;
    if round(p_pack_cost, 2) <> p_pack_cost then
      raise exception 'Pack Cost Price cannot have more than 2 decimal places.';
    end if;
    v_pack_cost := round(p_pack_cost, 2);
  end if;

  -- Issue 2: Separate already-Break-Bulk updates from initial Ordinary -> Break-Bulk conversion
  if v_med.break_bulk then
    if v_pack_cost is not null then
      v_tablet_cost := round(v_pack_cost / p_units_per_pack, 2);
    elsif v_med.units_per_pack is not null
          and v_med.units_per_pack <> p_units_per_pack
          and (coalesce(v_med.cost_price, 0) > 0 or v_has_open_batch_cost) then
      raise exception
        'Please re-confirm Pack Cost Price (GH¢) when changing Tablets in 1 Pack so default per-tablet cost remains accurate.';
    else
      v_tablet_cost := round(coalesce(v_med.cost_price, 0), 2);
    end if;
    -- NEVER overwrite existing Break-Bulk batch acquisition costs!
    v_convert_open_batch_costs := false;
  else
    -- Initial Ordinary -> Break-Bulk conversion
    if v_med.stock_quantity::bigint <> v_open_stock then
      raise exception
        'Cannot safely convert to Break-Bulk because medicine stock (%) does not match batch total (%). Reconcile stock first.',
        v_med.stock_quantity, v_open_stock;
    end if;

    if v_open_stock > 0 then
      if v_pack_cost is null or v_pack_cost <= 0 then
        raise exception
          'Cannot convert to Break-Bulk while % open unit(s) remain without a valid Pack Cost Price (GH¢). Confirm the original Pack Cost Price matching open stock, or reconcile open stock to 0 first.',
          v_open_stock;
      end if;

      if v_distinct_open_costs > 1 then
        raise exception
          'Cannot safely convert to Break-Bulk because open batches have different acquisition costs (GH¢ % to GH¢ %). Sell or reconcile open stock to 0 first so individual batch costs are not guessed.',
          to_char(v_min_open_cost, 'FM999999990.00'),
          to_char(v_max_open_cost, 'FM999999990.00');
      end if;

      if v_min_open_cost <= 0 then
        raise exception
          'Cannot safely convert to Break-Bulk because existing open stock has no recorded acquisition cost (GH¢ 0.00). Reconcile open stock to 0 or record the original cost basis first instead of guessing.';
      end if;

      if v_min_open_cost <> v_pack_cost then
        raise exception
          'Cannot safely convert to Break-Bulk because existing open batch cost (GH¢ %) does not match the entered Pack Cost Price (GH¢ %). Enter the exact original Pack Cost Price or reconcile open stock to 0 first.',
          to_char(v_min_open_cost, 'FM999999990.00'),
          to_char(v_pack_cost, 'FM999999990.00');
      end if;

      if (v_open_stock * p_units_per_pack::bigint) > 2147483647 then
        raise exception
          'Converted tablet quantity (% packs x % tablets/pack) exceeds maximum supported integer stock.',
          v_open_stock, p_units_per_pack;
      end if;

      v_tablet_cost := round(v_min_open_cost / p_units_per_pack, 2);
      v_convert_open_batch_costs := true;
    else
      -- Zero open stock: no open batches need cost conversion; depleted history stays untouched
      if v_pack_cost is not null then
        v_tablet_cost := round(v_pack_cost / p_units_per_pack, 2);
      elsif coalesce(v_med.cost_price, 0) > 0 then
        raise exception
          'Please enter Pack Cost Price (GH¢) when converting an existing medicine with a cost price to Break-Bulk so default per-tablet cost remains accurate.';
      else
        v_tablet_cost := 0;
      end if;
      v_convert_open_batch_costs := false;
    end if;
  end if;

  update public.medicines
  set
    break_bulk = true,
    units_per_pack = p_units_per_pack,
    tablets_per_strip = p_tablets_per_strip,
    pack_price = v_pack_price,
    strip_price = v_strip_price,
    tablet_price = v_tablet_price,
    selling_price = v_tablet_price,
    pack_cost = case
      when v_pack_cost is not null then v_pack_cost
      else pack_cost
    end,
    cost_price = case
      when v_pack_cost is not null or not v_med.break_bulk then v_tablet_cost
      else cost_price
    end
  where id = p_medicine_id
    and user_id = v_user_id
  returning * into v_updated;

  if v_convert_open_batch_costs then
    -- Explicit atomic per-batch unit-of-measure conversion (packs -> base tablets):
    --   * Converts EVERY open batch's quantity_remaining using p_units_per_pack.
    --   * Preserves exact combined acquisition cost on every batch.
    --   * Keeps medicines.stock_quantity = SUM(medicine_batches.quantity_remaining)
    --     via private.batch_apply_delta (p_increase_received = false).
    --   * Records 'manual_adjustment' (reference_type = 'unit_conversion') per
    --     converted batch so conversion is NEVER misrepresented as a purchase.
    --   * Depleted batches (quantity_remaining = 0) are completely untouched.
    for v_conv_batch in
      select *
      from public.medicine_batches
      where medicine_id = p_medicine_id
        and user_id = v_user_id
        and quantity_remaining > 0
      order by expiry_date asc, created_at asc, id asc
      for update
    loop
      v_old_packs := v_conv_batch.quantity_remaining;
      v_new_tablets := v_old_packs * p_units_per_pack;
      v_batch_delta := v_new_tablets - v_old_packs;
      v_exact_batch_cost := round(
        coalesce(v_conv_batch.cost_remaining, v_old_packs * v_min_open_cost),
        2
      );

      if v_batch_delta > 0 then
        v_delta_res := private.batch_apply_delta(
          v_user_id,
          p_medicine_id,
          v_conv_batch.id,
          v_batch_delta,
          false
        );

        v_conv_mov_id := private.insert_stock_movement(
          v_user_id,
          p_medicine_id,
          v_updated.name,
          v_conv_batch.batch_number,
          v_conv_batch.expiry_date,
          'manual_adjustment',
          (v_delta_res->>'agg_before')::integer,
          v_batch_delta,
          (v_delta_res->>'agg_after')::integer,
          p_medicine_id,
          'unit_conversion',
          'Break-Bulk unit conversion: ' || v_old_packs::text || ' pack' ||
            case when v_old_packs = 1 then '' else 's' end ||
            ' -> ' || v_new_tablets::text || ' tablets (' ||
            p_units_per_pack::text || ' tablets/pack)',
          'Converted batch ' || v_conv_batch.batch_number ||
            ' from packs to base tablets (exact acquisition cost preserved: GH¢ ' ||
            to_char(v_exact_batch_cost, 'FM999999990.00') || '; not a new purchase)',
          null,
          v_conv_batch.id
        );

        if v_conv_mov_id is null then
          raise exception 'Failed to record unit-of-measure conversion audit movement for batch %.',
            v_conv_batch.batch_number;
        end if;
      end if;

      update public.medicine_batches
      set
        selling_price = v_tablet_price,
        unit_cost = v_tablet_cost,
        total_acquisition_cost = v_exact_batch_cost,
        cost_remaining = v_exact_batch_cost
      where id = v_conv_batch.id
        and user_id = v_user_id;

      v_updated_batches := v_updated_batches + 1;
    end loop;

    select * into v_updated
    from public.medicines
    where id = p_medicine_id
      and user_id = v_user_id;
  else
    -- Already Break-Bulk (or 0 open stock): update selling_price on open batches
    -- only; NEVER overwrite existing batch acquisition costs or depleted batches.
    update public.medicine_batches
    set
      selling_price = v_tablet_price
    where medicine_id = p_medicine_id
      and user_id = v_user_id
      and quantity_remaining > 0;

    get diagnostics v_updated_batches = row_count;
  end if;

  return to_jsonb(v_updated) || jsonb_build_object('updated_open_batches', v_updated_batches);
end;
$$;

revoke execute on function public.configure_medicine_break_bulk(
  uuid, boolean, integer, integer, numeric, numeric, numeric, numeric
) from public, anon;

grant execute on function public.configure_medicine_break_bulk(
  uuid, boolean, integer, integer, numeric, numeric, numeric, numeric
) to authenticated;

-- ============================================================================
-- 2B. ATOMIC NEW BREAK-BULK MEDICINE CREATION RPC (H1)
-- Preserves the existing 14-arg public.create_medicine_with_opening_stock
-- completely untouched for ordinary medicines while guaranteeing that creating
-- a new Break-Bulk medicine executes opening-stock initialization AND
-- Break-Bulk configuration in ONE atomic transaction (zero half-created rows).
-- ============================================================================
create or replace function public.create_medicine_with_break_bulk(
  p_name text,
  p_generic_name text,
  p_brand text,
  p_category text,
  p_strength text,
  p_initial_stock integer,
  p_batch_number text,
  p_expiry_date date,
  p_supplier_id uuid default null,
  p_supplier_name text default '',
  p_requires_prescription boolean default false,
  p_idempotency_key text default null,
  p_units_per_pack integer default null,
  p_tablets_per_strip integer default null,
  p_pack_price numeric default null,
  p_strip_price numeric default null,
  p_tablet_price numeric default null,
  p_pack_cost numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_clean_key text := nullif(
    regexp_replace(coalesce(p_idempotency_key, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    ''
  );
  v_key_existed boolean := false;
  v_pack_price numeric(12, 2);
  v_strip_price numeric(12, 2);
  v_tablet_price numeric(12, 2);
  v_pack_cost numeric(12, 2);
  v_tablet_cost numeric(12, 2) := 0;
  v_initial_acq_cost numeric(14, 2) := 0;
  v_created jsonb;
  v_med_id uuid;
  v_existing public.medicines%rowtype;
  v_updated public.medicines%rowtype;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  -- HIGH-2: Serialize concurrent creation requests on the exact same advisory
  -- lock key as create_medicine_with_opening_stock (re-entrant within this TX)
  -- and record whether this idempotency key already existed BEFORE delegating.
  if v_clean_key is not null then
    perform pg_advisory_xact_lock(
      hashtextextended(v_user_id::text || ':create_med_idem:' || v_clean_key, 0)
    );

    select exists(
      select 1
      from private.medicine_creation_requests
      where user_id = v_user_id
        and idempotency_key = v_clean_key
    ) into v_key_existed;
  end if;

  -- Validate ALL Break-Bulk parameters BEFORE creating any medicine/batch row
  if p_units_per_pack is null or p_units_per_pack <= 0 then
    raise exception 'Tablets in 1 Pack (units_per_pack) must be a positive whole number.';
  end if;

  if p_tablets_per_strip is null or p_tablets_per_strip <= 0 then
    raise exception 'Tablets per Strip (tablets_per_strip) must be a positive whole number.';
  end if;

  if p_tablets_per_strip > p_units_per_pack then
    raise exception 'Tablets per Strip (%) cannot exceed Tablets in 1 Pack (%).',
      p_tablets_per_strip, p_units_per_pack;
  end if;

  if (p_units_per_pack % p_tablets_per_strip) <> 0 then
    raise exception 'Tablets in 1 Pack (%) must divide evenly by Tablets per Strip (%) for exact whole-number strip conversion.',
      p_units_per_pack, p_tablets_per_strip;
  end if;

  if p_pack_price is null or p_pack_price = 'NaN'::numeric or p_pack_price <= 0 then
    raise exception 'Pack Price must be greater than zero.';
  end if;
  if round(p_pack_price, 2) <> p_pack_price then
    raise exception 'Pack Price cannot have more than 2 decimal places.';
  end if;

  if p_strip_price is null or p_strip_price = 'NaN'::numeric or p_strip_price <= 0 then
    raise exception 'Strip Price must be greater than zero.';
  end if;
  if round(p_strip_price, 2) <> p_strip_price then
    raise exception 'Strip Price cannot have more than 2 decimal places.';
  end if;

  if p_tablet_price is null or p_tablet_price = 'NaN'::numeric or p_tablet_price <= 0 then
    raise exception 'Tablet Price must be greater than zero.';
  end if;
  if round(p_tablet_price, 2) <> p_tablet_price then
    raise exception 'Tablet Price cannot have more than 2 decimal places.';
  end if;

  v_pack_price := round(p_pack_price, 2);
  v_strip_price := round(p_strip_price, 2);
  v_tablet_price := round(p_tablet_price, 2);

  if p_pack_cost is not null then
    if p_pack_cost = 'NaN'::numeric or p_pack_cost < 0 then
      raise exception 'Pack Cost Price cannot be negative.';
    end if;
    if round(p_pack_cost, 2) <> p_pack_cost then
      raise exception 'Pack Cost Price cannot have more than 2 decimal places.';
    end if;
    v_pack_cost := round(p_pack_cost, 2);
    v_tablet_cost := round(v_pack_cost / p_units_per_pack, 2);
    v_initial_acq_cost := round((v_pack_cost * greatest(coalesce(p_initial_stock, 0), 0)) / p_units_per_pack, 2);
  end if;

  -- Step 1: Delegate to canonical 14-arg opening-stock RPC inside this same TX
  -- (opening batch is created directly with per-tablet v_tablet_price and v_tablet_cost).
  v_created := public.create_medicine_with_opening_stock(
    p_name,
    p_generic_name,
    p_brand,
    p_category,
    p_strength,
    v_tablet_price,
    v_tablet_cost,
    p_initial_stock,
    p_batch_number,
    p_expiry_date,
    p_supplier_id,
    p_supplier_name,
    p_requires_prescription,
    p_idempotency_key
  );

  v_med_id := (v_created->>'id')::uuid;

  select * into v_existing
  from public.medicines
  where id = v_med_id
    and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Newly created medicine could not be locked for Break-Bulk configuration.';
  end if;

  -- HIGH-2: Reject cross-RPC idempotency reuse so a key previously used for an
  -- ordinary medicine can NEVER silently hijack or mutate that medicine/batch.
  if v_key_existed and not v_existing.break_bulk then
    raise exception
      'Idempotency key conflict: this creation key was already used to create an ordinary medicine.';
  end if;

  -- Safe idempotent retry: if already configured as Break-Bulk, verify ALL
  -- Break-Bulk settings (including exact pack_cost) match without overwriting
  -- later batch changes.
  if v_existing.break_bulk then
    if v_existing.units_per_pack is distinct from p_units_per_pack
       or v_existing.tablets_per_strip is distinct from p_tablets_per_strip
       or v_existing.pack_price is distinct from v_pack_price
       or v_existing.strip_price is distinct from v_strip_price
       or v_existing.tablet_price is distinct from v_tablet_price
       or v_existing.pack_cost is distinct from v_pack_cost
    then
      raise exception 'Idempotency key conflict: this creation key was already used with different Break-Bulk settings.';
    end if;
    return to_jsonb(v_existing);
  end if;

  -- Step 2: Persist Break-Bulk configuration & exact pack_cost on the newly
  -- created row AND exact total_acquisition_cost / cost_remaining on its
  -- opening batch inside this exact same transaction.
  update public.medicines
  set
    break_bulk = true,
    units_per_pack = p_units_per_pack,
    tablets_per_strip = p_tablets_per_strip,
    pack_price = v_pack_price,
    strip_price = v_strip_price,
    tablet_price = v_tablet_price,
    pack_cost = v_pack_cost,
    selling_price = v_tablet_price,
    cost_price = v_tablet_cost
  where id = v_med_id
    and user_id = v_user_id
  returning * into v_updated;

  if v_pack_cost is not null then
    update public.medicine_batches
    set
      total_acquisition_cost = v_initial_acq_cost,
      cost_remaining = v_initial_acq_cost
    where medicine_id = v_med_id
      and user_id = v_user_id
      and is_opening_balance = true;
  end if;

  return to_jsonb(v_updated);
end;
$$;

revoke execute on function public.create_medicine_with_break_bulk(
  text, text, text, text, text, integer, text, date, uuid, text, boolean, text,
  integer, integer, numeric, numeric, numeric, numeric
) from public, anon;

grant execute on function public.create_medicine_with_break_bulk(
  text, text, text, text, text, integer, text, date, uuid, text, boolean, text,
  integer, integer, numeric, numeric, numeric, numeric
) to authenticated;

-- ============================================================================
-- 2C. ATOMIC EXISTING-MEDICINE BREAK-BULK UPDATE / CONVERSION RPC (Issue 1)
-- Executes ALL existing-medicine Break-Bulk edits, Ordinary -> Break-Bulk
-- conversions, Break-Bulk disabling (when open stock = 0), metadata updates,
-- and optional stock adjustments inside ONE single atomic transaction.
-- Any failure at any stage rolls back ALL changes cleanly.
-- ============================================================================
create or replace function public.update_medicine_with_break_bulk(
  p_medicine_id uuid,
  p_name text,
  p_generic_name text,
  p_brand text,
  p_category text,
  p_strength text,
  p_supplier_id uuid default null,
  p_supplier_name text default '',
  p_requires_prescription boolean default false,
  p_break_bulk boolean default true,
  p_units_per_pack integer default null,
  p_tablets_per_strip integer default null,
  p_pack_price numeric default null,
  p_strip_price numeric default null,
  p_tablet_price numeric default null,
  p_pack_cost numeric default null,
  p_ordinary_selling_price numeric default null,
  p_ordinary_cost_price numeric default null,
  p_target_stock_quantity integer default null,
  p_stock_adjustment_reason text default 'Updated from Edit Medicine',
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_clean_name text := regexp_replace(coalesce(p_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_clean_generic text := regexp_replace(coalesce(p_generic_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_clean_brand text := regexp_replace(coalesce(p_brand, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_clean_strength text := regexp_replace(coalesce(p_strength, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_clean_supplier_name text := regexp_replace(coalesce(p_supplier_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_clean_reason text := regexp_replace(coalesce(p_stock_adjustment_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_db_supplier_name text;
  v_med public.medicines%rowtype;
  v_final public.medicines%rowtype;
  v_ord_selling numeric(12, 2);
  v_ord_cost numeric(12, 2);
  v_post_conv_stock integer := 0;
  v_stock_delta integer := 0;
  v_configured jsonb;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_medicine_id is null then
    raise exception 'Medicine ID is required.';
  end if;

  if p_break_bulk is null then
    raise exception 'Break-bulk flag is required.';
  end if;

  if v_clean_name = '' then
    raise exception 'Medicine Name is required.';
  end if;

  if v_clean_generic = '' then
    raise exception 'Generic Name is required.';
  end if;

  if p_category is null or p_category not in (
    'Tablets',
    'Syrup',
    'Injection',
    'Cream',
    'Antibiotic',
    'Painkiller',
    'Vitamins',
    'First Aid'
  ) then
    raise exception 'Invalid medicine category.';
  end if;

  if p_target_stock_quantity is not null and p_target_stock_quantity < 0 then
    raise exception 'Target stock quantity cannot be negative.';
  end if;

  if p_supplier_id is not null then
    select name into v_db_supplier_name
    from public.suppliers
    where id = p_supplier_id
      and user_id = v_user_id;

    if not found then
      raise exception 'Selected supplier not found in this pharmacy.';
    end if;

    v_clean_supplier_name := coalesce(nullif(trim(v_db_supplier_name), ''), v_clean_supplier_name);
  end if;

  if not p_break_bulk then
    if p_ordinary_selling_price is null
       or p_ordinary_selling_price = 'NaN'::numeric
       or p_ordinary_selling_price < 0 then
      raise exception 'Please enter a valid Selling Price.';
    end if;
    if round(p_ordinary_selling_price, 2) <> p_ordinary_selling_price then
      raise exception 'Selling Price cannot have more than 2 decimal places.';
    end if;

    if p_ordinary_cost_price is null
       or p_ordinary_cost_price = 'NaN'::numeric
       or p_ordinary_cost_price < 0 then
      raise exception 'Please enter a valid Cost Price.';
    end if;
    if round(p_ordinary_cost_price, 2) <> p_ordinary_cost_price then
      raise exception 'Cost Price cannot have more than 2 decimal places.';
    end if;

    v_ord_selling := round(p_ordinary_selling_price, 2);
    v_ord_cost := round(p_ordinary_cost_price, 2);
  end if;

  -- Lock medicine and batches deterministically BEFORE any writes
  select * into v_med
  from public.medicines
  where id = p_medicine_id
    and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Medicine not found in this pharmacy.';
  end if;

  perform 1
  from public.medicine_batches
  where medicine_id = p_medicine_id
    and user_id = v_user_id
  order by expiry_date asc, created_at asc, id asc
  for update;

  -- Step 1: Validate & apply Break-Bulk configuration/conversion/disabling
  -- (enforces Issue 2 batch cost preservation & M3 safe disabling)
  v_configured := public.configure_medicine_break_bulk(
    p_medicine_id,
    p_break_bulk,
    p_units_per_pack,
    p_tablets_per_strip,
    p_pack_price,
    p_strip_price,
    p_tablet_price,
    p_pack_cost
  );

  -- Step 2: Update non-batch metadata (and ordinary prices if disabling)
  update public.medicines
  set
    name = v_clean_name,
    generic_name = v_clean_generic,
    brand = v_clean_brand,
    category = p_category,
    strength = v_clean_strength,
    supplier_id = p_supplier_id,
    supplier_name = v_clean_supplier_name,
    requires_prescription = coalesce(p_requires_prescription, false),
    selling_price = case
      when not p_break_bulk then v_ord_selling
      else selling_price
    end,
    cost_price = case
      when not p_break_bulk then v_ord_cost
      else cost_price
    end
  where id = p_medicine_id
    and user_id = v_user_id;

  -- Step 3: Compare p_target_stock_quantity against post-conversion stock
  -- (NOT old pre-conversion v_med.stock_quantity!).
  -- Example: 30 ordinary packs @ 30 tablets/pack converts in Step 1 to 900
  -- base tablets across open batches. If the pharmacist confirmed 1 pack
  -- (30 tablets), v_post_conv_stock = 900 and p_target_stock_quantity = 30,
  -- so delta = -870 tablets (reconciling 900 -> 30 and cost_remaining
  -- GH¢ 300.00 -> GH¢ 10.00 atomically with a clear audit trail).
  select stock_quantity into v_post_conv_stock
  from public.medicines
  where id = p_medicine_id
    and user_id = v_user_id;

  if not v_med.break_bulk
     and p_break_bulk
     and v_post_conv_stock = 0
     and coalesce(p_target_stock_quantity, 0) > 0 then
    raise exception
      'Cannot add new Break-Bulk stock directly into historical 0-stock ordinary batches during conversion. Convert at 0 packs first, then use Quick Restock to receive the new Break-Bulk batch.';
  end if;

  -- HIGH-4: Symmetric guard — refuse adding ordinary stock into historical
  -- 0-stock Break-Bulk (tablet) batches while disabling Break-Bulk.
  if v_med.break_bulk
     and not p_break_bulk
     and coalesce(p_target_stock_quantity, 0) > 0 then
    raise exception
      'Cannot add ordinary stock directly into historical 0-stock Break-Bulk batches while disabling Break-Bulk. Disable Break-Bulk at 0 stock first, then use Quick Restock to receive ordinary stock into a fresh batch.';
  end if;

  if p_target_stock_quantity is not null and p_target_stock_quantity <> v_post_conv_stock then
    v_stock_delta := p_target_stock_quantity - v_post_conv_stock;
    if v_clean_reason = '' then
      v_clean_reason := 'Updated from Edit Medicine';
    end if;

    perform public.adjust_medicine_stock(
      p_medicine_id,
      'manual_adjustment',
      v_stock_delta,
      v_clean_reason,
      case
        when not v_med.break_bulk and p_break_bulk then
          'Post-conversion stock reconciliation: changed from ' || v_post_conv_stock::text || ' to ' || p_target_stock_quantity::text || ' tablets'
        else
          'Changed from ' || v_post_conv_stock::text || ' to ' || p_target_stock_quantity::text
      end,
      null,
      null,
      p_idempotency_key
    );
  end if;

  select * into v_final
  from public.medicines
  where id = p_medicine_id
    and user_id = v_user_id;

  return to_jsonb(v_final);
end;
$$;

revoke execute on function public.update_medicine_with_break_bulk(
  uuid, text, text, text, text, text, uuid, text, boolean, boolean,
  integer, integer, numeric, numeric, numeric, numeric, numeric, numeric,
  integer, text, text
) from public, anon;

grant execute on function public.update_medicine_with_break_bulk(
  uuid, text, text, text, text, text, uuid, text, boolean, boolean,
  integer, integer, numeric, numeric, numeric, numeric, numeric, numeric,
  integer, text, text
) to authenticated;

-- ============================================================================
-- 3. UPGRADE public.complete_sale (EXACT 8-ARG SIGNATURE PRESERVED)
-- Supports item, tablet, strip, and pack sales using authoritative DB prices
-- and integer conversion ratios, FEFO cross-batch deduction via existing
-- private.batch_apply_delta + 15-arg private.insert_stock_movement, cumulative-
-- target rounding (M1: guarantees line_total >= 0 and zero penny drift),
-- customer-level sales.items_count, V2.03.02 payment validation, and credit.
-- ============================================================================
create or replace function public.complete_sale(
  p_receipt_number text,
  p_patient_id uuid,
  p_patient_name text,
  p_doctor_name text,
  p_payment_method text,
  p_items jsonb,
  p_amount_paid numeric,
  p_idempotency_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_sale_id uuid;
  v_sale_item_id uuid;
  v_existing_sale public.sales%rowtype;
  v_existing_initial_paid numeric(12, 2) := 0;
  v_expected_total numeric(12, 2) := 0;
  v_total numeric(12, 2) := 0;
  v_profit numeric(12, 2) := 0;
  v_items_count integer := 0;
  v_has_rx boolean := false;
  v_is_credit boolean := (p_payment_method = 'Credit');
  v_amount_paid numeric(12, 2);
  v_credit_paid numeric(12, 2) := 0;
  v_outstanding numeric(12, 2) := 0;
  v_item jsonb;
  v_med public.medicines%rowtype;
  v_batch public.medicine_batches%rowtype;
  v_medicine_id uuid;
  v_qty integer;
  v_unit_type text;
  v_tablets_per_unit integer;
  v_unit_price numeric(12, 2);
  v_line_required_tablets bigint;
  v_line_expected_total numeric(12, 2);
  v_required_tablets_by_med jsonb := '{}'::jsonb;
  v_med_required_tablets bigint;
  v_batch_count bigint;
  v_total_batch_stock bigint;
  v_sellable_batch_stock bigint;
  v_remaining_tablets integer;
  v_cum_tablets integer;
  v_cum_target numeric(12, 2);
  v_allocated_line_total numeric(12, 2);
  v_take_tablets integer;
  v_slice_total numeric(12, 2);
  v_slice_qty integer;
  v_slice_unit_type text;
  v_slice_unit_price numeric(12, 2);
  v_slice_unit_cost numeric(12, 2);
  v_slice_cost_total numeric(12, 2);
  v_delta_res jsonb;
  v_movement_reason text;
  v_patient_record_name text;
  v_patient_name text := coalesce(nullif(trim(p_patient_name), ''), 'Walk-in Customer');
  v_clean_receipt text := trim(coalesce(p_receipt_number, ''));
  v_clean_idem_key text := nullif(
    regexp_replace(coalesce(p_idempotency_key, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    ''
  );
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if v_clean_receipt = '' then
    raise exception 'Receipt number is required';
  end if;

  if p_payment_method is null or p_payment_method not in
    ('Cash', 'MTN MoMo', 'Telecel Cash', 'Card', 'Credit') then
    raise exception 'Invalid payment method';
  end if;

  if p_amount_paid is null or p_amount_paid = 'NaN'::numeric then
    raise exception 'Amount paid is required';
  end if;

  if p_amount_paid < 0 then
    raise exception 'Amount paid cannot be negative';
  end if;

  if round(p_amount_paid, 2) <> p_amount_paid then
    raise exception 'Amount paid cannot have more than 2 decimal places';
  end if;

  v_amount_paid := round(p_amount_paid, 2);

  if v_clean_idem_key is not null then
    if length(v_clean_idem_key) > 128 then
      raise exception 'Idempotency key must not exceed 128 characters';
    end if;

    perform pg_advisory_xact_lock(
      hashtext('pharmamate:complete_sale:' || v_user_id::text || ':' || v_clean_idem_key)
    );

    select * into v_existing_sale
    from public.sales
    where user_id = v_user_id
      and idempotency_key = v_clean_idem_key;

    if found then
      if v_is_credit then
        select coalesce(amount, 0) into v_existing_initial_paid
        from public.credit_payments
        where user_id = v_user_id
          and sale_id = v_existing_sale.id
          and payment_type = 'initial_credit_payment'
        limit 1;
        v_existing_initial_paid := coalesce(v_existing_initial_paid, 0);
      end if;

      if v_existing_sale.payment_method <> p_payment_method
         or v_existing_sale.patient_id is distinct from p_patient_id
         or (v_is_credit and v_existing_initial_paid <> v_amount_paid)
         or (not v_is_credit and v_existing_sale.total_amount <> v_amount_paid)
      then
        raise exception 'Idempotency key conflict: this checkout key was already used for a different sale.';
      end if;

      return v_existing_sale.id;
    end if;
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Cart must be a JSON array';
  end if;

  if jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty';
  end if;

  if jsonb_array_length(p_items) > 100 then
    raise exception 'A sale cannot contain more than 100 cart lines';
  end if;

  if v_is_credit and p_patient_id is null then
    raise exception 'Please select a patient for credit sales';
  end if;

  -- Pass 1: Structural & unit_type validation on every cart line
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item->>'medicine_id', '') = ''
       or coalesce(v_item->>'quantity', '') = '' then
      raise exception 'Each cart line must contain medicine_id and quantity';
    end if;

    begin
      v_medicine_id := (v_item->>'medicine_id')::uuid;
      v_qty := (v_item->>'quantity')::integer;
    exception when others then
      raise exception 'Cart contains an invalid medicine ID or quantity';
    end;

    if v_qty is null or v_qty <= 0 then
      raise exception 'Cart quantities must be positive whole numbers';
    end if;

    v_unit_type := lower(coalesce(nullif(trim(v_item->>'unit_type'), ''), 'item'));
    if v_unit_type not in ('item', 'tablet', 'strip', 'pack') then
      raise exception 'Invalid selling unit: %', v_unit_type;
    end if;
  end loop;

  -- Pass 2: Deterministically lock all referenced medicines & batches FIRST
  for v_medicine_id in
    select distinct (cart_line.value->>'medicine_id')::uuid as med_id
    from jsonb_array_elements(p_items) as cart_line(value)
    order by med_id
  loop
    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id
    for update;

    if not found then
      raise exception 'Medicine not found in this pharmacy';
    end if;

    if v_med.is_archived then
      raise exception '% is archived and cannot be sold. Restore it from Medicines first.', v_med.name;
    end if;

    perform 1
    from public.medicine_batches
    where medicine_id = v_medicine_id
      and user_id = v_user_id
    order by expiry_date asc, created_at asc, id asc
    for update;
  end loop;

  -- Pass 3: Resolve authoritative server prices, conversion ratios, combined
  -- base-tablet requirements per medicine, and trusted expected total
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_medicine_id := (v_item->>'medicine_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;
    v_unit_type := lower(coalesce(nullif(trim(v_item->>'unit_type'), ''), 'item'));

    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id;

    if v_unit_type = 'item' then
      v_tablets_per_unit := 1;
      v_unit_price := v_med.selling_price;
    else
      if not v_med.break_bulk then
        raise exception '% is not configured for % selling in Supabase. Save its Break-Bulk setup in Medicines first.',
          v_med.name, v_unit_type;
      end if;

      if v_med.units_per_pack is null or v_med.units_per_pack <= 0
         or v_med.tablets_per_strip is null or v_med.tablets_per_strip <= 0
         or v_med.tablets_per_strip > v_med.units_per_pack
         or (v_med.units_per_pack % v_med.tablets_per_strip) <> 0 then
        raise exception '% has an invalid Break-Bulk conversion ratio. Update it in Medicines before selling.',
          v_med.name;
      end if;

      if v_unit_type = 'tablet' then
        v_tablets_per_unit := 1;
        v_unit_price := coalesce(v_med.tablet_price, v_med.selling_price);
      elsif v_unit_type = 'strip' then
        v_tablets_per_unit := v_med.tablets_per_strip;
        v_unit_price := v_med.strip_price;
      elsif v_unit_type = 'pack' then
        v_tablets_per_unit := v_med.units_per_pack;
        v_unit_price := v_med.pack_price;
      end if;

      if v_unit_price is null or v_unit_price <= 0 then
        raise exception '% has no valid % selling price configured.', v_med.name, v_unit_type;
      end if;
    end if;

    v_line_required_tablets := v_qty::bigint * v_tablets_per_unit::bigint;
    v_med_required_tablets :=
      coalesce((v_required_tablets_by_med->>v_medicine_id::text)::bigint, 0) + v_line_required_tablets;
    v_required_tablets_by_med := jsonb_set(
      v_required_tablets_by_med,
      array[v_medicine_id::text],
      to_jsonb(v_med_required_tablets),
      true
    );

    if v_med.requires_prescription then
      v_has_rx := true;
    end if;

    v_expected_total := round(
      v_expected_total + round(v_unit_price * v_qty, 2),
      2
    );
  end loop;

  -- Pass 4: Verify combined non-expired batch stock covers total base units per medicine
  for v_medicine_id in
    select key::uuid as med_id
    from jsonb_each_text(v_required_tablets_by_med)
    order by med_id
  loop
    v_med_required_tablets := (v_required_tablets_by_med->>v_medicine_id::text)::bigint;

    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id;

    select
      count(*),
      coalesce(sum(quantity_remaining), 0),
      coalesce(sum(quantity_remaining) filter (
        where expiry_date >= current_date and quantity_remaining > 0
      ), 0)
    into v_batch_count, v_total_batch_stock, v_sellable_batch_stock
    from public.medicine_batches
    where medicine_id = v_medicine_id
      and user_id = v_user_id;

    if v_batch_count = 0 then
      raise exception 'No batch records exist for %. Please reconcile stock before selling.', v_med.name;
    end if;

    if v_sellable_batch_stock = 0 then
      if v_total_batch_stock > 0 or v_med.expiry_date < current_date then
        raise exception 'Expired! Cannot sell %', v_med.name;
      end if;
      raise exception 'Not enough stock for % (available: 0, requested: %)',
        v_med.name, v_med_required_tablets;
    end if;

    if v_sellable_batch_stock < v_med_required_tablets then
      if v_med.break_bulk then
        raise exception 'Not enough non-expired tablets for % (available: % tablets, requested: % tablets)',
          v_med.name, v_sellable_batch_stock, v_med_required_tablets;
      end if;
      raise exception 'Not enough non-expired stock for % (available: %, requested: %)',
        v_med.name, v_sellable_batch_stock, v_med_required_tablets;
    end if;
  end loop;

  -- Server-side payment validation against trusted DB total (before any mutations)
  if v_is_credit then
    if v_amount_paid > v_expected_total then
      raise exception 'Amount paid (GH¢ %) cannot exceed the sale total (GH¢ %).',
        to_char(v_amount_paid, 'FM999999990.00'),
        to_char(v_expected_total, 'FM999999990.00');
    end if;
    v_credit_paid := v_amount_paid;
    v_outstanding := round(v_expected_total - v_amount_paid, 2);
  else
    if v_amount_paid < v_expected_total then
      raise exception 'Underpayment rejected: % payment is short by GH¢ %. Exact amount required: GH¢ %.',
        p_payment_method,
        to_char(v_expected_total - v_amount_paid, 'FM999999990.00'),
        to_char(v_expected_total, 'FM999999990.00');
    end if;
    if v_amount_paid > v_expected_total then
      raise exception 'Overpayment rejected: % payment exceeds total by GH¢ %. Exact amount required: GH¢ %.',
        p_payment_method,
        to_char(v_amount_paid - v_expected_total, 'FM999999990.00'),
        to_char(v_expected_total, 'FM999999990.00');
    end if;
    v_credit_paid := v_expected_total;
    v_outstanding := 0;
  end if;

  if p_patient_id is not null then
    select name into v_patient_record_name
    from public.patients
    where id = p_patient_id
      and user_id = v_user_id
    for update;

    if not found then
      raise exception 'Selected patient not found in this pharmacy';
    end if;

    if v_is_credit or nullif(trim(p_patient_name), '') is null then
      v_patient_name := v_patient_record_name;
    end if;
  end if;

  if v_has_rx then
    if nullif(trim(p_patient_name), '') is null
       or nullif(trim(p_doctor_name), '') is null then
      raise exception 'Prescription medicine requires Patient Name and Doctor Name';
    end if;
  end if;

  insert into public.sales (
    user_id, receipt_number, patient_id, patient_name, doctor_name,
    payment_method, is_credit, credit_paid, total_amount,
    total_profit, items_count, idempotency_key
  )
  values (
    v_user_id,
    v_clean_receipt,
    p_patient_id,
    v_patient_name,
    coalesce(trim(p_doctor_name), ''),
    p_payment_method,
    v_is_credit,
    0,
    0,
    0,
    0,
    v_clean_idem_key
  )
  returning id into v_sale_id;

  -- Pass 5: FEFO base-tablet batch allocation, sale_items, & stock_movements
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_medicine_id := (v_item->>'medicine_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;
    v_unit_type := lower(coalesce(nullif(trim(v_item->>'unit_type'), ''), 'item'));

    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id;

    if v_unit_type = 'item' then
      v_tablets_per_unit := 1;
      v_unit_price := v_med.selling_price;
    elsif v_unit_type = 'tablet' then
      v_tablets_per_unit := 1;
      v_unit_price := coalesce(v_med.tablet_price, v_med.selling_price);
    elsif v_unit_type = 'strip' then
      v_tablets_per_unit := v_med.tablets_per_strip;
      v_unit_price := v_med.strip_price;
    else
      v_tablets_per_unit := v_med.units_per_pack;
      v_unit_price := v_med.pack_price;
    end if;

    v_line_required_tablets := v_qty::bigint * v_tablets_per_unit::bigint;
    v_line_expected_total := round(v_unit_price * v_qty, 2);
    v_remaining_tablets := v_line_required_tablets::integer;
    v_cum_tablets := 0;
    v_allocated_line_total := 0;

    -- M1: Count customer cart quantity ONCE per cart line (not per internal batch slice)
    v_items_count := v_items_count + v_qty;

    for v_batch in
      select *
      from public.medicine_batches
      where medicine_id = v_medicine_id
        and user_id = v_user_id
        and expiry_date >= current_date
        and quantity_remaining > 0
      order by expiry_date asc, created_at asc, id asc
      for update
    loop
      exit when v_remaining_tablets <= 0;
      v_take_tablets := least(v_remaining_tablets, v_batch.quantity_remaining);

      v_delta_res := private.batch_apply_delta(
        v_user_id,
        v_med.id,
        v_batch.id,
        -v_take_tablets,
        false
      );

      -- M1: Cumulative-target rounding across FEFO slices.
      -- Guarantees v_slice_total >= 0 for every slice and exact sum = v_line_expected_total.
      v_cum_tablets := v_cum_tablets + v_take_tablets;
      v_cum_target := round(
        (v_line_expected_total * v_cum_tablets) / v_line_required_tablets,
        2
      );
      v_slice_total := round(v_cum_target - v_allocated_line_total, 2);
      v_allocated_line_total := v_cum_target;

      -- Exact perpetual acquisition cost allocation (zero rounding drift across
      -- non-even divisions like GH¢ 10.00 / 30 or GH¢ 20.00 / 60).
      -- Falls back cleanly to round(unit_cost * take_tablets, 2) on historical
      -- batches where cost_remaining IS NULL.
      if v_batch.cost_remaining is not null then
        if v_take_tablets = v_batch.quantity_remaining then
          v_slice_cost_total := round(v_batch.cost_remaining, 2);
        else
          v_slice_cost_total := least(
            round(v_batch.cost_remaining, 2),
            round((v_batch.cost_remaining * v_take_tablets) / v_batch.quantity_remaining, 2)
          );
        end if;

        update public.medicine_batches
        set cost_remaining = greatest(0, round(cost_remaining - v_slice_cost_total, 2))
        where id = v_batch.id
          and user_id = v_user_id;
      else
        v_slice_cost_total := round(v_batch.unit_cost * v_take_tablets, 2);
      end if;

      if (v_take_tablets % v_tablets_per_unit) = 0 then
        v_slice_qty := v_take_tablets / v_tablets_per_unit;
        v_slice_unit_type := v_unit_type;
        v_slice_unit_price := v_unit_price;
        v_slice_unit_cost := round(v_slice_cost_total / v_slice_qty, 2);
      else
        -- Mid-strip / mid-pack cross-batch split: record exact base tablets taken from this batch
        v_slice_qty := v_take_tablets;
        v_slice_unit_type := 'tablet';
        v_slice_unit_price := round(v_slice_total / v_take_tablets, 2);
        v_slice_unit_cost := round(v_slice_cost_total / v_take_tablets, 2);
      end if;

      v_total := round(v_total + v_slice_total, 2);
      v_profit := round(v_profit + round(v_slice_total - v_slice_cost_total, 2), 2);

      insert into public.sale_items (
        user_id, sale_id, medicine_id, batch_id, medicine_name, generic_name,
        strength, batch_number, expiry_date, dosage_instruction,
        quantity, unit_price, unit_cost, cost_total, line_total, requires_prescription,
        unit_type, units_deducted
      )
      values (
        v_user_id,
        v_sale_id,
        v_med.id,
        v_batch.id,
        v_med.name,
        v_med.generic_name,
        v_med.strength,
        v_batch.batch_number,
        v_batch.expiry_date,
        coalesce(trim(v_item->>'dosage_instruction'), ''),
        v_slice_qty,
        v_slice_unit_price,
        v_slice_unit_cost,
        v_slice_cost_total,
        v_slice_total,
        v_med.requires_prescription,
        v_slice_unit_type,
        v_take_tablets
      )
      returning id into v_sale_item_id;

      if v_unit_type in ('strip', 'pack') then
        v_movement_reason :=
          'Sale ' || v_clean_receipt || ' (' || v_unit_type || ': ' || v_take_tablets || ' tablets)';
      elsif v_unit_type = 'tablet' then
        v_movement_reason :=
          'Sale ' || v_clean_receipt || ' (' || v_take_tablets || ' tablet' ||
          case when v_take_tablets = 1 then '' else 's' end || ')';
      else
        v_movement_reason := 'Sale ' || v_clean_receipt;
      end if;

      if private.insert_stock_movement(
        v_user_id,
        v_med.id,
        v_med.name,
        v_batch.batch_number,
        v_batch.expiry_date,
        'sale',
        (v_delta_res->>'agg_before')::integer,
        -v_take_tablets,
        (v_delta_res->>'agg_after')::integer,
        v_sale_id,
        'sale',
        v_movement_reason,
        coalesce(trim(v_item->>'dosage_instruction'), ''),
        'sale_item:' || v_sale_item_id::text,
        v_batch.id
      ) is null then
        raise exception 'Failed to record stock movement audit entry for sale item.';
      end if;

      v_remaining_tablets := v_remaining_tablets - v_take_tablets;
    end loop;

    if v_remaining_tablets > 0 then
      raise exception 'Could not allocate full quantity for % across non-expired batches', v_med.name;
    end if;
  end loop;

  if v_total <> v_expected_total then
    raise exception 'Calculated sale total mismatch (expected: %, allocated: %). Transaction rolled back.',
      v_expected_total, v_total;
  end if;

  update public.sales
  set
    total_amount = v_total,
    total_profit = v_profit,
    items_count = v_items_count,
    credit_paid = v_credit_paid
  where id = v_sale_id
    and user_id = v_user_id;

  if v_is_credit then
    if v_outstanding > 0 then
      update public.patients
      set amount_owed = round(amount_owed + v_outstanding, 2)
      where id = p_patient_id
        and user_id = v_user_id;
    end if;

    if v_credit_paid > 0 then
      insert into public.credit_payments (
        user_id,
        patient_id,
        sale_id,
        amount,
        payment_type,
        notes,
        idempotency_key
      )
      values (
        v_user_id,
        p_patient_id,
        v_sale_id,
        v_credit_paid,
        'initial_credit_payment',
        'Initial payment for ' || v_clean_receipt,
        'sale_initial_credit_payment:' || v_sale_id::text
      );
    end if;
  end if;

  return v_sale_id;
end;
$$;

revoke execute on function public.complete_sale(text, uuid, text, text, text, jsonb, numeric, text)
  from public, anon;
grant execute on function public.complete_sale(text, uuid, text, text, text, jsonb, numeric, text)
  to authenticated;

-- ============================================================================
-- 4. UPGRADE public.void_sale (EXACT 2-ARG SIGNATURE PRESERVED)
-- Restores exact units_deducted for Strip/Pack sales and exact quantity for
-- historical 'item' sales (never trusting legacy DEFAULT 1 on 'item' rows)
-- and single-tablet sales. Preserves NULL batch_id historical fallback and
-- Credit balance reversal.
-- ============================================================================
create or replace function public.void_sale(
  p_sale_id uuid,
  p_reason text default ''
)
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_sale public.sales%rowtype;
  v_med public.medicines%rowtype;
  v_item record;
  v_lock_med_id uuid;
  v_target_batch public.medicine_batches%rowtype;
  v_delta_res jsonb;
  v_has_exact_batch boolean;
  v_movement_batch_id uuid;
  v_movement_notes text;
  v_restore_units integer;
  v_restore_cost numeric(12, 2);
  v_unpaid numeric(12, 2);
  v_clean_reason text := coalesce(nullif(trim(p_reason), ''), 'Canceled by pharmacist');
  v_voided_at timestamptz := now();
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_sale
  from public.sales
  where id = p_sale_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Sale not found';
  end if;

  if v_sale.status = 'voided' then
    raise exception 'This sale is already canceled.';
  end if;

  for v_lock_med_id in
    select distinct medicine_id
    from public.sale_items
    where sale_id = p_sale_id
      and user_id = v_user_id
      and medicine_id is not null
    order by medicine_id
  loop
    perform 1
    from public.medicines
    where id = v_lock_med_id and user_id = v_user_id
    for update;

    perform 1
    from public.medicine_batches
    where medicine_id = v_lock_med_id and user_id = v_user_id
    order by expiry_date asc, created_at asc, id asc
    for update;
  end loop;

  for v_item in
    select
      id,
      medicine_id,
      batch_id,
      medicine_name,
      batch_number,
      expiry_date,
      quantity,
      unit_type,
      units_deducted,
      cost_total
    from public.sale_items
    where sale_id = p_sale_id and user_id = v_user_id
    order by id
  loop
    if v_item.medicine_id is not null then
      select * into v_med
      from public.medicines
      where id = v_item.medicine_id and user_id = v_user_id;

      if found then
        -- HIGH-1: Refuse auto-voiding a pre-conversion Ordinary ('item') sale
        -- after the medicine has been converted to Break-Bulk so 1 historical
        -- pack is never silently restored as 1 tablet with a tablet-scale cost.
        if v_med.break_bulk
           and coalesce(v_item.unit_type, 'item') = 'item' then
          raise exception
            'Cannot automatically void historical ordinary sale % for % because this medicine has since been converted to Break-Bulk (tablets). Reconcile the returned stock manually so packs are not miscounted as single tablets.',
            v_sale.receipt_number, v_med.name;
        end if;

        v_has_exact_batch := false;

        if v_item.batch_id is not null then
          select * into v_target_batch
          from public.medicine_batches
          where id = v_item.batch_id
            and medicine_id = v_med.id
            and user_id = v_user_id
          for update;

          if found then
            v_has_exact_batch := true;
          end if;
        end if;

        if not v_has_exact_batch then
          select * into v_target_batch
          from public.medicine_batches
          where medicine_id = v_med.id
            and user_id = v_user_id
          order by
            case
              when lower(trim(batch_number)) = lower(trim(coalesce(v_item.batch_number, '')))
                   and expiry_date = v_item.expiry_date then 0
              when is_opening_balance then 1
              else 2
            end asc,
            created_at desc,
            id asc
          limit 1
          for update;

          if not found then
            raise exception 'No batch record found for % to restore canceled sale stock.', v_med.name;
          end if;
        end if;

        -- Historical-safe restoration:
        -- * 'strip' / 'pack' (written only by V2.03.03 complete_sale) -> exact units_deducted
        -- * 'item' / 'tablet' (incl. all legacy sales where units_deducted defaulted to 1) -> exact quantity
        v_restore_units := case
          when v_item.unit_type in ('strip', 'pack') then v_item.units_deducted
          else v_item.quantity
        end;

        if v_restore_units is null or v_restore_units <= 0 then
          raise exception 'Invalid restoration quantity for sale item %.', v_item.id;
        end if;

        v_delta_res := private.batch_apply_delta(
          v_user_id,
          v_med.id,
          v_target_batch.id,
          v_restore_units,
          false
        );

        -- Restore exact pesewa acquisition cost back to the batch pool when tracked
        if v_target_batch.cost_remaining is not null then
          v_restore_cost := coalesce(
            v_item.cost_total,
            round(v_target_batch.unit_cost * v_restore_units, 2)
          );
          update public.medicine_batches
          set cost_remaining = round(cost_remaining + v_restore_cost, 2)
          where id = v_target_batch.id
            and user_id = v_user_id;
        end if;

        if v_has_exact_batch then
          v_movement_batch_id := v_target_batch.id;
          if v_item.unit_type in ('strip', 'pack') then
            v_movement_notes :=
              'Reversal of ' || v_sale.receipt_number || ' (' ||
              v_item.quantity || ' ' || v_item.unit_type || ' = ' ||
              v_restore_units || ' tablets)';
          else
            v_movement_notes := 'Reversal of ' || v_sale.receipt_number;
          end if;
        else
          v_movement_batch_id := null;
          v_movement_notes :=
            'Reversal of ' || v_sale.receipt_number ||
            ' (restored to batch ' || v_target_batch.batch_number ||
            '; original sale had no batch_id)';
        end if;

        if private.insert_stock_movement(
          v_user_id,
          v_med.id,
          coalesce(nullif(trim(v_item.medicine_name), ''), v_med.name),
          coalesce(nullif(trim(v_item.batch_number), ''), v_target_batch.batch_number),
          coalesce(v_item.expiry_date, v_target_batch.expiry_date),
          'sale_void',
          (v_delta_res->>'agg_before')::integer,
          v_restore_units,
          (v_delta_res->>'agg_after')::integer,
          p_sale_id,
          'sale',
          v_clean_reason,
          v_movement_notes,
          'sale_void_item:' || v_item.id::text,
          v_movement_batch_id
        ) is null then
          raise exception 'Failed to record stock movement reversal for voided sale item.';
        end if;
      end if;
    end if;
  end loop;

  if v_sale.is_credit and v_sale.patient_id is not null then
    v_unpaid := greatest(0, v_sale.total_amount - v_sale.credit_paid);
    if v_unpaid > 0 then
      update public.patients
      set amount_owed = greatest(0, amount_owed - v_unpaid)
      where id = v_sale.patient_id and user_id = v_user_id;
    end if;
  end if;

  update public.sales
  set
    status = 'voided',
    void_reason = v_clean_reason,
    voided_at = v_voided_at
  where id = p_sale_id and user_id = v_user_id;

  return v_voided_at;
end;
$$;

revoke execute on function public.void_sale(uuid, text) from public, anon;
grant execute on function public.void_sale(uuid, text) to authenticated;

-- ============================================================================
-- 4B. UPGRADE public.adjust_medicine_stock (EXACT 8-ARG SIGNATURE PRESERVED)
-- Preserves all V2.03.01 & V2.02.1 validation, locking, idempotency, and audit
-- logging while maintaining exact total_acquisition_cost / cost_remaining on
-- restocks (using medicines.pack_cost / units_per_pack for Break-Bulk medicines)
-- and proportional cost_remaining updates on adjustments.
-- ============================================================================
create or replace function public.adjust_medicine_stock(
  p_medicine_id uuid,
  p_movement_type text,
  p_quantity_change integer,
  p_reason text default '',
  p_notes text default '',
  p_new_batch_number text default null,
  p_new_expiry_date date default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_med public.medicines%rowtype;
  v_existing public.stock_movements%rowtype;
  v_clean_reason text := regexp_replace(
    coalesce(p_reason, ''),
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
  );
  v_clean_key text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_target_batch_no text := nullif(trim(coalesce(p_new_batch_number, '')), '');
  v_batch public.medicine_batches%rowtype;
  v_delta_res jsonb;
  v_received_batch_id uuid;
  v_added_cost numeric(14, 2);
  v_slice_cost numeric(14, 2);
  v_total_batch_stock bigint;
  v_qty_before integer;
  v_qty_after integer;
  v_remaining integer;
  v_take integer;
  v_part_idx integer := 0;
  v_slice_key text;
  v_ref_type text;
  v_first_movement_id uuid;
  v_movement_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_movement_type not in (
    'stock_received',
    'manual_adjustment',
    'damaged',
    'expired',
    'customer_return'
  ) then
    raise exception 'Invalid stock movement type';
  end if;

  if p_quantity_change is null or p_quantity_change = 0 then
    raise exception 'Stock change quantity cannot be zero';
  end if;

  if p_movement_type in ('stock_received', 'customer_return') and p_quantity_change < 0 then
    raise exception '% must be a positive quantity', p_movement_type;
  end if;

  if p_movement_type in ('damaged', 'expired') and p_quantity_change > 0 then
    raise exception '% must deduct stock (negative quantity)', p_movement_type;
  end if;

  if v_clean_reason = '' then
    raise exception 'Please provide a reason for this stock movement.';
  end if;

  if v_clean_key is not null then
    if v_clean_key ~ ':part:[0-9]+$' then
      raise exception 'Invalid idempotency key format.';
    end if;

    perform pg_advisory_xact_lock(
      hashtextextended(v_user_id::text || ':stock_idem:' || v_clean_key, 0)
    );

    select * into v_existing
    from public.stock_movements
    where user_id = v_user_id
      and idempotency_key = v_clean_key;

    if found then
      declare
        v_existing_total_change integer;
        v_existing_final_after integer;
      begin
        select coalesce(sum(sm.quantity_changed), v_existing.quantity_changed)::integer
          into v_existing_total_change
        from public.stock_movements sm
        where sm.user_id = v_user_id
          and (
            sm.idempotency_key = v_clean_key
            or left(sm.idempotency_key, length(v_clean_key) + 6) = v_clean_key || ':part:'
          );

        if v_existing.medicine_id is distinct from p_medicine_id
           or v_existing.movement_type <> p_movement_type
           or v_existing_total_change <> p_quantity_change
        then
          raise exception 'Idempotency key was already used for a different medicine or stock operation.';
        end if;

        select coalesce(sm.quantity_after, v_existing.quantity_after)
          into v_existing_final_after
        from public.stock_movements sm
        where sm.user_id = v_user_id
          and (
            sm.idempotency_key = v_clean_key
            or left(sm.idempotency_key, length(v_clean_key) + 6) = v_clean_key || ':part:'
          )
        order by
          case
            when sm.idempotency_key = v_clean_key then 1
            else coalesce(nullif(substring(sm.idempotency_key from ':part:([0-9]+)$'), ''), '1')::integer
          end desc
        limit 1;

        select stock_quantity into v_qty_after
        from public.medicines
        where id = p_medicine_id
          and user_id = v_user_id;

        return jsonb_build_object(
          'movement_id', v_existing.id,
          'medicine_id', p_medicine_id,
          'stock_quantity', coalesce(v_qty_after, v_existing_final_after),
          'quantity_before', v_existing.quantity_before,
          'quantity_changed', v_existing_total_change,
          'quantity_after', v_existing_final_after,
          'duplicate', true
        );
      end;
    end if;
  end if;

  select * into v_med
  from public.medicines
  where id = p_medicine_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Medicine not found in this pharmacy';
  end if;

  perform 1
  from public.medicine_batches
  where medicine_id = v_med.id
    and user_id = v_user_id
  order by expiry_date asc, created_at asc, id asc
  for update;

  v_ref_type := case p_movement_type
    when 'stock_received' then 'restock'
    when 'manual_adjustment' then 'adjustment'
    when 'damaged' then 'damage'
    when 'expired' then 'expiry'
    when 'customer_return' then 'return'
    else 'adjustment'
  end;

  v_qty_before := v_med.stock_quantity;

  if p_movement_type = 'stock_received' then
    v_delta_res := private.batch_receive_stock(
      v_user_id,
      v_med.id,
      v_target_batch_no,
      p_new_expiry_date,
      p_quantity_change,
      v_clean_key
    );
    v_qty_after := (v_delta_res->>'agg_after')::integer;
    v_received_batch_id := (v_delta_res->>'batch_id')::uuid;

    -- Exact acquisition cost for newly received stock (preserves GH¢ 10/30, GH¢ 20/60, etc.)
    if v_med.break_bulk and v_med.pack_cost is not null and coalesce(v_med.units_per_pack, 0) > 0 then
      v_added_cost := round((v_med.pack_cost * p_quantity_change) / v_med.units_per_pack, 2);

      update public.medicine_batches
      set
        total_acquisition_cost = round(
          coalesce(total_acquisition_cost, round(greatest(quantity_received - p_quantity_change, 0) * unit_cost, 2))
          + v_added_cost,
          2
        ),
        cost_remaining = round(
          coalesce(cost_remaining, round(greatest(quantity_remaining - p_quantity_change, 0) * unit_cost, 2))
          + v_added_cost,
          2
        )
      where id = v_received_batch_id
        and user_id = v_user_id;
    elsif exists (
      select 1 from public.medicine_batches
      where id = v_received_batch_id and user_id = v_user_id and cost_remaining is not null
    ) then
      v_added_cost := round(v_med.cost_price * p_quantity_change, 2);
      update public.medicine_batches
      set
        total_acquisition_cost = round(coalesce(total_acquisition_cost, 0) + v_added_cost, 2),
        cost_remaining = round(cost_remaining + v_added_cost, 2)
      where id = v_received_batch_id
        and user_id = v_user_id;
    end if;

    v_first_movement_id := private.insert_stock_movement(
      v_user_id,
      v_med.id,
      v_med.name,
      v_delta_res->>'batch_number',
      (v_delta_res->>'expiry_date')::date,
      p_movement_type,
      (v_delta_res->>'agg_before')::integer,
      p_quantity_change,
      v_qty_after,
      v_med.id,
      v_ref_type,
      v_clean_reason,
      coalesce(trim(p_notes), ''),
      v_clean_key,
      v_received_batch_id
    );

    if v_first_movement_id is null then
      raise exception 'Failed to record stock movement audit entry (duplicate idempotency key).';
    end if;

  elsif p_quantity_change > 0 then
    select * into v_batch
    from public.medicine_batches
    where medicine_id = v_med.id
      and user_id = v_user_id
    order by
      case
        when v_target_batch_no is not null
             and lower(trim(batch_number)) = lower(v_target_batch_no)
             and (p_new_expiry_date is null or expiry_date = p_new_expiry_date) then 0
        when quantity_remaining > 0 and expiry_date >= current_date then 1
        when quantity_remaining > 0 then 2
        when is_opening_balance then 3
        else 4
      end asc,
      case when quantity_remaining > 0 then expiry_date end asc,
      created_at desc,
      id asc
    limit 1
    for update;

    if not found then
      raise exception 'No batch record found for %. Please reconcile stock first.', v_med.name;
    end if;

    v_delta_res := private.batch_apply_delta(
      v_user_id,
      v_med.id,
      v_batch.id,
      p_quantity_change,
      false
    );
    v_qty_after := (v_delta_res->>'agg_after')::integer;

    -- HIGH-3: Derive added acquisition cost from the target batch's OWN
    -- recorded acquisition cost basis (never overwriting an older batch's cost
    -- basis with a newer medicine-level pack_cost after a supplier price hike).
    if v_batch.cost_remaining is not null then
      if v_batch.quantity_remaining > 0 then
        v_added_cost := round(
          (v_batch.cost_remaining * p_quantity_change::numeric) / v_batch.quantity_remaining,
          2
        );
        -- On an exact full return back to original quantity_received, snap
        -- within 2 pesewas to total_acquisition_cost to eliminate 1-pesewa
        -- rounding overshoot (e.g., 6.67 + 3.34 -> exact 10.00).
        if p_movement_type = 'customer_return'
           and v_batch.total_acquisition_cost is not null
           and (v_batch.quantity_remaining + p_quantity_change) = v_batch.quantity_received
           and abs(round(v_batch.cost_remaining + v_added_cost, 2) - v_batch.total_acquisition_cost) <= 0.02
        then
          v_added_cost := greatest(
            0,
            round(v_batch.total_acquisition_cost - v_batch.cost_remaining, 2)
          );
        end if;
      elsif v_batch.total_acquisition_cost is not null
            and v_batch.quantity_received > 0
            and abs(round(v_batch.total_acquisition_cost / v_batch.quantity_received, 2) - v_batch.unit_cost) <= 0.02
      then
        -- Depleted non-converted batch: use its exact original acquisition rate
        v_added_cost := round(
          (v_batch.total_acquisition_cost * p_quantity_change::numeric) / v_batch.quantity_received,
          2
        );
      elsif v_batch.unit_cost > 0 then
        -- Depleted converted batch (quantity_received still in historical packs):
        -- preserve this batch's own per-tablet unit_cost, NOT newer pack_cost.
        v_added_cost := round(v_batch.unit_cost * p_quantity_change, 2);
      elsif v_med.break_bulk
            and v_med.pack_cost is not null
            and coalesce(v_med.units_per_pack, 0) > 0 then
        v_added_cost := round((v_med.pack_cost * p_quantity_change::numeric) / v_med.units_per_pack, 2);
      else
        v_added_cost := round(v_batch.unit_cost * p_quantity_change, 2);
      end if;

      update public.medicine_batches
      set cost_remaining = round(cost_remaining + v_added_cost, 2)
      where id = v_batch.id
        and user_id = v_user_id;
    end if;

    v_first_movement_id := private.insert_stock_movement(
      v_user_id,
      v_med.id,
      v_med.name,
      v_batch.batch_number,
      v_batch.expiry_date,
      p_movement_type,
      (v_delta_res->>'agg_before')::integer,
      p_quantity_change,
      v_qty_after,
      v_med.id,
      v_ref_type,
      v_clean_reason,
      coalesce(trim(p_notes), ''),
      v_clean_key,
      v_batch.id
    );

    if v_first_movement_id is null then
      raise exception 'Failed to record stock movement audit entry (duplicate idempotency key).';
    end if;

  else
    select coalesce(sum(quantity_remaining), 0) into v_total_batch_stock
    from public.medicine_batches
    where medicine_id = v_med.id
      and user_id = v_user_id;

    if v_total_batch_stock < abs(p_quantity_change) then
      raise exception 'Not enough stock for % (available: %, attempted change: %)',
        v_med.name, v_total_batch_stock, p_quantity_change;
    end if;

    v_remaining := abs(p_quantity_change);

    for v_batch in
      select *
      from public.medicine_batches
      where medicine_id = v_med.id
        and user_id = v_user_id
        and quantity_remaining > 0
      order by
        case
          when v_target_batch_no is not null
               and lower(trim(batch_number)) = lower(v_target_batch_no)
               and (p_new_expiry_date is null or expiry_date = p_new_expiry_date) then 0
          when p_movement_type = 'expired' and expiry_date < current_date then 1
          else 2
        end asc,
        expiry_date asc,
        created_at asc,
        id asc
      for update
    loop
      exit when v_remaining <= 0;
      v_take := least(v_remaining, v_batch.quantity_remaining);
      v_part_idx := v_part_idx + 1;

      v_delta_res := private.batch_apply_delta(
        v_user_id,
        v_med.id,
        v_batch.id,
        -v_take,
        false
      );

      if v_batch.cost_remaining is not null then
        if v_take = v_batch.quantity_remaining then
          v_slice_cost := round(v_batch.cost_remaining, 2);
        else
          v_slice_cost := least(
            round(v_batch.cost_remaining, 2),
            round((v_batch.cost_remaining * v_take) / v_batch.quantity_remaining, 2)
          );
        end if;
        update public.medicine_batches
        set cost_remaining = greatest(0, round(cost_remaining - v_slice_cost, 2))
        where id = v_batch.id
          and user_id = v_user_id;
      end if;

      v_slice_key := case
        when v_clean_key is null then null
        when v_part_idx = 1 then v_clean_key
        else v_clean_key || ':part:' || v_part_idx::text
      end;

      v_movement_id := private.insert_stock_movement(
        v_user_id,
        v_med.id,
        v_med.name,
        v_batch.batch_number,
        v_batch.expiry_date,
        p_movement_type,
        (v_delta_res->>'agg_before')::integer,
        -v_take,
        (v_delta_res->>'agg_after')::integer,
        v_med.id,
        v_ref_type,
        v_clean_reason,
        coalesce(trim(p_notes), ''),
        v_slice_key,
        v_batch.id
      );

      if v_movement_id is null then
        raise exception 'Failed to record stock movement audit entry (duplicate idempotency key).';
      end if;

      if v_first_movement_id is null then
        v_first_movement_id := v_movement_id;
      end if;

      v_qty_after := (v_delta_res->>'agg_after')::integer;
      v_remaining := v_remaining - v_take;
    end loop;

    if v_remaining > 0 then
      raise exception 'Could not allocate full deduction for % across available batches', v_med.name;
    end if;
  end if;

  return jsonb_build_object(
    'movement_id', v_first_movement_id,
    'medicine_id', v_med.id,
    'stock_quantity', v_qty_after,
    'quantity_before', v_qty_before,
    'quantity_changed', p_quantity_change,
    'quantity_after', v_qty_after,
    'duplicate', false
  );
end;
$$;

revoke execute on function public.adjust_medicine_stock(
  uuid, text, integer, text, text, text, date, text
) from public, anon;
grant execute on function public.adjust_medicine_stock(
  uuid, text, integer, text, text, text, date, text
) to authenticated;

-- ============================================================================
-- 5. POST-MIGRATION SECURITY, SIGNATURE & INTEGRITY GUARDS (M2)
-- ============================================================================
do $$
declare
  v_cnt bigint;
  v_args integer;
  v_leaked_private bigint;
  v_stock_drift bigint;
  v_col record;
  v_prot_col text;
begin
  -- A) Confirm exact preserved RPC signatures + new Break-Bulk RPCs
  for v_col in
    select * from (values
      ('complete_sale', 8),
      ('void_sale', 2),
      ('adjust_medicine_stock', 8),
      ('create_medicine_with_opening_stock', 14),
      ('record_credit_payment', 3),
      ('configure_medicine_break_bulk', 8),
      ('create_medicine_with_break_bulk', 18),
      ('update_medicine_with_break_bulk', 21)
    ) as expected(fn_name, expected_args)
  loop
    select count(*), coalesce(max(p.pronargs), 0)
      into v_cnt, v_args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f'
      and n.nspname = 'public'
      and p.proname = v_col.fn_name;

    if v_cnt <> 1 or v_args <> v_col.expected_args then
      raise exception
        'V2.03.03 aborted: expected 1 public.% with % args (found %, args=%).',
        v_col.fn_name, v_col.expected_args, v_cnt, v_args;
    end if;

    if exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prokind = 'f' and n.nspname = 'public' and p.proname = v_col.fn_name
        and (not p.prosecdef
             or has_function_privilege('anon', p.oid, 'EXECUTE')
             or not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    ) then
      raise exception 'V2.03.03 aborted: security/privilege guard failed for public.%.', v_col.fn_name;
    end if;
  end loop;

  -- B) Zero direct INSERT privilege on public.medicines (table + every column)
  if has_table_privilege('anon', 'public.medicines', 'INSERT')
     or has_table_privilege('authenticated', 'public.medicines', 'INSERT')
  then
    raise exception 'V2.03.03 aborted: client roles must not have INSERT on public.medicines.';
  end if;

  for v_col in
    select a.attnum, a.attname, c.oid as reloid
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'medicines'
      and a.attnum > 0 and not a.attisdropped
  loop
    if has_column_privilege('anon', v_col.reloid, v_col.attnum, 'INSERT')
       or has_column_privilege('authenticated', v_col.reloid, v_col.attnum, 'INSERT')
    then
      raise exception 'V2.03.03 aborted: client role holds INSERT on public.medicines.%.', v_col.attname;
    end if;
  end loop;

  -- C) M2: Protected, archival, and break-bulk columns on public.medicines must
  -- NOT be directly updatable by either anon OR authenticated
  foreach v_prot_col in array array[
    'stock_quantity',
    'batch_number',
    'expiry_date',
    'is_archived',
    'archived_at',
    'archived_reason',
    'break_bulk',
    'units_per_pack',
    'tablets_per_strip',
    'pack_price',
    'strip_price',
    'tablet_price',
    'pack_cost'
  ]
  loop
    if has_column_privilege('anon', 'public.medicines', v_prot_col, 'UPDATE')
       or has_column_privilege('authenticated', 'public.medicines', v_prot_col, 'UPDATE')
    then
      raise exception
        'V2.03.03 aborted: client role must not have direct UPDATE on public.medicines.%.',
        v_prot_col;
    end if;
  end loop;

  -- D) Zero leaked privileges on schema private or any private function
  if has_schema_privilege('anon', 'private', 'USAGE')
     or has_schema_privilege('authenticated', 'private', 'USAGE')
  then
    raise exception 'V2.03.03 aborted: client roles must not have USAGE on schema private.';
  end if;

  select count(*) into v_leaked_private
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f' and n.nspname = 'private'
    and (has_function_privilege('anon', p.oid, 'EXECUTE')
         or has_function_privilege('authenticated', p.oid, 'EXECUTE'));

  if v_leaked_private > 0 then
    raise exception 'V2.03.03 aborted: % private function(s) leaked EXECUTE to client roles.', v_leaked_private;
  end if;

  -- E) M2: Zero per-user stock drift between medicines and medicine_batches
  select count(*) into v_stock_drift
  from public.medicines m
  left join (
    select user_id, medicine_id, coalesce(sum(quantity_remaining), 0) as bsum
    from public.medicine_batches
    group by user_id, medicine_id
  ) b on b.medicine_id = m.id
     and b.user_id = m.user_id
  where m.stock_quantity <> coalesce(b.bsum, 0);

  if v_stock_drift > 0 then
    raise exception 'V2.03.03 aborted: % medicine(s) have stock drift vs medicine_batches.', v_stock_drift;
  end if;
end;
$$;

commit;
