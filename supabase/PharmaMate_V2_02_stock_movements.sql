-- PharmaMate POS - V2.02 Stock Movement History & Inventory Audit Trail
-- Create as a separate migration AFTER PharmaMate_V2_01_checkout_hardening.sql.
-- IMPORTANT:
--   * Do NOT overwrite schema.sql or V2.01.
--   * Take a Supabase database backup before running in production.
--   * Does NOT delete, truncate, or rewrite any existing medicines, sales, or sale_items.
--   * Existing medicines remain untouched; movements are logged for all future actions.
--   * Backfills one idempotent 'initial_stock' movement per existing medicine with stock_quantity > 0.
--   * Dependency: Apply PharmaMate_V2_01_checkout_hardening.sql FIRST so
--     uq_sales_user_receipt_number (and its duplicate-receipt preflight check) exist.

begin;

-- ============================================================================
-- 1. NON-EXPOSED PRIVATE SCHEMA FOR CONTROLLED AUDIT WRITES
-- PostgREST exposes public by default; keeping the writer helper in private
-- prevents clients from calling it directly over HTTP.
-- ============================================================================
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- ============================================================================
-- 2. STOCK MOVEMENTS TABLE (APPEND-ONLY AUDIT TRAIL)
-- Each medicines row represents a single batch; batch_number and expiry_date
-- are snapshotted per movement so batch history stays accurate even if a
-- medicine record is later edited or deleted (medicine_id ON DELETE SET NULL).
-- ============================================================================
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  medicine_id uuid references public.medicines(id) on delete set null,
  medicine_name text not null,
  batch_number text not null default '',
  expiry_date date,
  movement_type text not null check (
    movement_type in (
      'sale',
      'sale_void',
      'stock_received',
      'manual_adjustment',
      'damaged',
      'expired',
      'customer_return',
      'initial_stock'
    )
  ),
  quantity_before integer not null check (quantity_before >= 0),
  quantity_changed integer not null check (quantity_changed <> 0),
  quantity_after integer not null check (quantity_after >= 0),
  reference_id uuid,
  reference_type text not null default '',
  reason text not null default '',
  notes text not null default '',
  idempotency_key text,
  created_at timestamptz not null default now(),
  constraint chk_stock_movements_balance
    check (quantity_before + quantity_changed = quantity_after)
);

-- Indexes for fast filtering by pharmacy, date, medicine, batch, type, reference
create index if not exists idx_stock_movements_user_created
  on public.stock_movements (user_id, created_at desc);

create index if not exists idx_stock_movements_medicine_id
  on public.stock_movements (medicine_id);

create index if not exists idx_stock_movements_user_batch
  on public.stock_movements (user_id, batch_number);

create index if not exists idx_stock_movements_user_type
  on public.stock_movements (user_id, movement_type);

create index if not exists idx_stock_movements_reference
  on public.stock_movements (reference_type, reference_id)
  where reference_id is not null;

-- Prevent duplicate movement records on retried operations
create unique index if not exists uq_stock_movements_user_idempotency
  on public.stock_movements (user_id, idempotency_key)
  where idempotency_key is not null;

-- ============================================================================
-- 3. LEAST-PRIVILEGE GRANTS & ROW LEVEL SECURITY (READ-ONLY FOR USERS)
-- Ordinary users can only SELECT their own stock movement history.
-- Direct INSERT, UPDATE, and DELETE are revoked from public, anon, authenticated.
-- ============================================================================
revoke all on table public.stock_movements from public, anon, authenticated;
grant select on table public.stock_movements to authenticated;

alter table public.stock_movements enable row level security;

drop policy if exists "stock_movements_select_own" on public.stock_movements;
create policy "stock_movements_select_own" on public.stock_movements
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- ============================================================================
-- 4. IMMUTABILITY TRIGGER (DEFENSE IN DEPTH)
-- Blocks edits and deletes on historical movement records.
-- Permits ONLY the FK ON DELETE SET NULL clearing of medicine_id when the
-- referenced medicine row has actually been deleted and no other field changed.
-- ============================================================================
create or replace function private.enforce_stock_movements_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Stock movement records are immutable and cannot be deleted.';
  end if;

  if tg_op = 'UPDATE' then
    if old.medicine_id is not null
       and new.medicine_id is null
       and old.id is not distinct from new.id
       and old.user_id is not distinct from new.user_id
       and old.medicine_name is not distinct from new.medicine_name
       and old.batch_number is not distinct from new.batch_number
       and old.expiry_date is not distinct from new.expiry_date
       and old.movement_type is not distinct from new.movement_type
       and old.quantity_before is not distinct from new.quantity_before
       and old.quantity_changed is not distinct from new.quantity_changed
       and old.quantity_after is not distinct from new.quantity_after
       and old.reference_id is not distinct from new.reference_id
       and old.reference_type is not distinct from new.reference_type
       and old.reason is not distinct from new.reason
       and old.notes is not distinct from new.notes
       and old.idempotency_key is not distinct from new.idempotency_key
       and old.created_at is not distinct from new.created_at
       and not exists (select 1 from public.medicines where id = old.medicine_id)
    then
      return new;
    end if;

    raise exception 'Stock movement records are immutable and cannot be edited.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_stock_movements_immutable on public.stock_movements;
create trigger trg_stock_movements_immutable
  before update or delete on public.stock_movements
  for each row execute function private.enforce_stock_movements_immutable();

-- ============================================================================
-- 5. CONTROLLED MOVEMENT WRITER HELPER (IN NON-EXPOSED private SCHEMA)
-- Verifies ownership and that quantity_after matches the real locked medicine
-- balance inside the current transaction before inserting.
-- Uses ON CONFLICT DO NOTHING on idempotency_key to prevent duplicate records.
-- ============================================================================
create or replace function private.insert_stock_movement(
  p_user_id uuid,
  p_medicine_id uuid,
  p_medicine_name text,
  p_batch_number text,
  p_expiry_date date,
  p_movement_type text,
  p_quantity_before integer,
  p_quantity_changed integer,
  p_quantity_after integer,
  p_reference_id uuid default null,
  p_reference_type text default '',
  p_reason text default '',
  p_notes text default '',
  p_idempotency_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_auth_uid uuid := auth.uid();
  v_actual_stock integer;
  v_movement_id uuid;
begin
  if v_auth_uid is null or p_user_id is null or v_auth_uid <> p_user_id then
    raise exception 'Not authorized to record stock movement';
  end if;

  if p_quantity_before < 0 or p_quantity_after < 0 or p_quantity_changed = 0 then
    raise exception 'Invalid stock movement quantities';
  end if;

  if p_quantity_before + p_quantity_changed <> p_quantity_after then
    raise exception 'Stock balance mismatch: % + % <> %',
      p_quantity_before, p_quantity_changed, p_quantity_after;
  end if;

  -- Confirm the movement matches the real medicine balance owned by this user
  select stock_quantity into v_actual_stock
  from public.medicines
  where id = p_medicine_id
    and user_id = p_user_id;

  if not found then
    raise exception 'Medicine not found in this pharmacy';
  end if;

  if v_actual_stock <> p_quantity_after then
    raise exception 'Stock balance mismatch against medicine record (actual: %, expected: %)',
      v_actual_stock, p_quantity_after;
  end if;

  insert into public.stock_movements (
    user_id,
    medicine_id,
    medicine_name,
    batch_number,
    expiry_date,
    movement_type,
    quantity_before,
    quantity_changed,
    quantity_after,
    reference_id,
    reference_type,
    reason,
    notes,
    idempotency_key
  )
  values (
    p_user_id,
    p_medicine_id,
    coalesce(nullif(trim(p_medicine_name), ''), 'Unknown Medicine'),
    coalesce(trim(p_batch_number), ''),
    p_expiry_date,
    p_movement_type,
    p_quantity_before,
    p_quantity_changed,
    p_quantity_after,
    p_reference_id,
    coalesce(trim(p_reference_type), ''),
    coalesce(trim(p_reason), ''),
    coalesce(trim(p_notes), ''),
    nullif(trim(coalesce(p_idempotency_key, '')), '')
  )
  on conflict (user_id, idempotency_key)
    where idempotency_key is not null
  do nothing
  returning id into v_movement_id;

  return v_movement_id;
end;
$$;

revoke execute on function private.insert_stock_movement(
  uuid, uuid, text, text, date, text, integer, integer, integer, uuid, text, text, text, text
) from public, anon;
grant execute on function private.insert_stock_movement(
  uuid, uuid, text, text, date, text, integer, integer, integer, uuid, text, text, text, text
) to authenticated;

-- ============================================================================
-- 6. AUTOMATIC INITIAL STOCK MOVEMENT ON NEW MEDICINE INSERT
-- Only fires for new medicines inserted with stock_quantity > 0.
-- Does not modify or backfill existing records.
-- Uses the same deterministic idempotency_key as the one-time backfill below.
-- ============================================================================
create or replace function private.log_initial_medicine_stock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.stock_quantity > 0 and auth.uid() is not null and auth.uid() = new.user_id then
    perform private.insert_stock_movement(
      new.user_id,
      new.id,
      new.name,
      new.batch_number,
      new.expiry_date,
      'initial_stock',
      0,
      new.stock_quantity,
      new.stock_quantity,
      new.id,
      'medicine',
      'Opening stock for new batch',
      '',
      'initial_stock:' || new.id::text
    );
  end if;
  return new;
end;
$$;

revoke execute on function private.log_initial_medicine_stock() from public, anon, authenticated;

drop trigger if exists trg_medicines_initial_stock_movement on public.medicines;
create trigger trg_medicines_initial_stock_movement
  after insert on public.medicines
  for each row execute function private.log_initial_medicine_stock();

-- ============================================================================
-- 6B. ONE-TIME OPENING-STOCK BACKFILL FOR EXISTING MEDICINES
-- Records an 'initial_stock' movement (0 -> +stock_quantity -> stock_quantity)
-- for every existing medicine with stock_quantity > 0 that has no movement
-- history yet.
--
-- Safety guarantees:
--   * Runs directly inside the migration transaction (auth.uid() is NULL in
--     migrations, so private.insert_stock_movement intentionally rejects calls).
--   * Deterministic idempotency_key ('initial_stock:' || m.id::text) matches
--     trg_medicines_initial_stock_movement so duplicates are impossible.
--   * NOT EXISTS guard ensures a medicine that started at 0 and was later
--     restocked will NOT receive a fake opening balance if this SQL is re-run.
--   * Medicines with stock_quantity = 0 are skipped (quantity_changed <> 0).
--   * Leaves all existing medicines, sales, sale_items, and receipts untouched.
-- ============================================================================
insert into public.stock_movements (
  user_id,
  medicine_id,
  medicine_name,
  batch_number,
  expiry_date,
  movement_type,
  quantity_before,
  quantity_changed,
  quantity_after,
  reference_id,
  reference_type,
  reason,
  notes,
  idempotency_key
)
select
  m.user_id,
  m.id,
  coalesce(nullif(trim(m.name), ''), 'Unknown Medicine'),
  coalesce(trim(m.batch_number), ''),
  m.expiry_date,
  'initial_stock',
  0,
  m.stock_quantity,
  m.stock_quantity,
  m.id,
  'medicine',
  'Opening balance before stock history tracking',
  'Backfilled by V2.02 migration',
  'initial_stock:' || m.id::text
from public.medicines m
where m.stock_quantity > 0
  and not exists (
    select 1
    from public.stock_movements sm
    where sm.user_id = m.user_id
      and sm.medicine_id = m.id
  )
on conflict (user_id, idempotency_key)
  where idempotency_key is not null
do nothing;

-- ============================================================================
-- 7. UPDATE complete_sale (PRESERVES EXACT V2.01 SIGNATURE & HARDENING)
-- Atomically deducts stock and records one 'sale' stock_movement per line.
-- Uses UPDATE ... RETURNING so duplicate lines log exact sequential balances.
-- ============================================================================
create or replace function public.complete_sale(
  p_receipt_number text,
  p_patient_id uuid,
  p_patient_name text,
  p_doctor_name text,
  p_payment_method text,
  p_items jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_sale_id uuid;
  v_sale_item_id uuid;
  v_total numeric(12, 2) := 0;
  v_profit numeric(12, 2) := 0;
  v_items_count integer := 0;
  v_has_rx boolean := false;
  v_is_credit boolean := (p_payment_method = 'Credit');
  v_item jsonb;
  v_med public.medicines%rowtype;
  v_medicine_id uuid;
  v_qty integer;
  v_required_qty bigint;
  v_qty_before integer;
  v_qty_after integer;
  v_line_total numeric(12, 2);
  v_patient_record_name text;
  v_patient_name text := coalesce(nullif(trim(p_patient_name), ''), 'Walk-in Customer');
  v_clean_receipt text := trim(coalesce(p_receipt_number, ''));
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
  end loop;

  -- Deterministic lock order + combined stock check across duplicate lines
  for v_medicine_id, v_required_qty in
    select (cart_line.value->>'medicine_id')::uuid,
           sum((cart_line.value->>'quantity')::integer)::bigint
    from jsonb_array_elements(p_items) as cart_line(value)
    group by (cart_line.value->>'medicine_id')::uuid
    order by (cart_line.value->>'medicine_id')::uuid
  loop
    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id
    for update;

    if not found then
      raise exception 'Medicine not found in this pharmacy';
    end if;

    if v_med.expiry_date < current_date then
      raise exception 'Expired! Cannot sell %', v_med.name;
    end if;

    if v_med.stock_quantity < v_required_qty then
      raise exception 'Not enough stock for % (available: %, requested: %)',
        v_med.name, v_med.stock_quantity, v_required_qty;
    end if;
  end loop;

  -- Patient ownership check; preserves explicit Rx patient name on non-credit sales
  if p_patient_id is not null then
    select name into v_patient_record_name
    from public.patients
    where id = p_patient_id
      and user_id = v_user_id;

    if not found then
      raise exception 'Selected patient not found in this pharmacy';
    end if;

    if v_is_credit or nullif(trim(p_patient_name), '') is null then
      v_patient_name := v_patient_record_name;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_medicine_id := (v_item->>'medicine_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;

    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id;

    if v_med.requires_prescription then
      v_has_rx := true;
    end if;

    v_line_total := round(v_med.selling_price * v_qty, 2);
    v_total := v_total + v_line_total;
    v_profit := v_profit + round((v_med.selling_price - v_med.cost_price) * v_qty, 2);
    v_items_count := v_items_count + v_qty;
  end loop;

  if v_has_rx then
    if nullif(trim(p_patient_name), '') is null
       or nullif(trim(p_doctor_name), '') is null then
      raise exception 'Prescription medicine requires Patient Name and Doctor Name';
    end if;
  end if;

  insert into public.sales (
    user_id, receipt_number, patient_id, patient_name, doctor_name,
    payment_method, is_credit, credit_paid, total_amount,
    total_profit, items_count
  )
  values (
    v_user_id,
    v_clean_receipt,
    p_patient_id,
    v_patient_name,
    coalesce(trim(p_doctor_name), ''),
    p_payment_method,
    v_is_credit,
    case when v_is_credit then 0 else v_total end,
    v_total,
    v_profit,
    v_items_count
  )
  returning id into v_sale_id;

  -- Insert sale_items, deduct stock atomically, and log exact before/delta/after movement
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_medicine_id := (v_item->>'medicine_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;

    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id;

    v_line_total := round(v_med.selling_price * v_qty, 2);

    insert into public.sale_items (
      user_id, sale_id, medicine_id, medicine_name, generic_name,
      strength, batch_number, expiry_date, dosage_instruction,
      quantity, unit_price, unit_cost, line_total, requires_prescription
    )
    values (
      v_user_id,
      v_sale_id,
      v_med.id,
      v_med.name,
      v_med.generic_name,
      v_med.strength,
      v_med.batch_number,
      v_med.expiry_date,
      coalesce(trim(v_item->>'dosage_instruction'), ''),
      v_qty,
      v_med.selling_price,
      v_med.cost_price,
      v_line_total,
      v_med.requires_prescription
    )
    returning id into v_sale_item_id;

    update public.medicines
    set stock_quantity = stock_quantity - v_qty
    where id = v_med.id
      and user_id = v_user_id
    returning stock_quantity into v_qty_after;

    v_qty_before := v_qty_after + v_qty;

    perform private.insert_stock_movement(
      v_user_id,
      v_med.id,
      v_med.name,
      v_med.batch_number,
      v_med.expiry_date,
      'sale',
      v_qty_before,
      -v_qty,
      v_qty_after,
      v_sale_id,
      'sale',
      'Sale ' || v_clean_receipt,
      coalesce(trim(v_item->>'dosage_instruction'), ''),
      'sale_item:' || v_sale_item_id::text
    );
  end loop;

  if v_is_credit then
    update public.patients
    set amount_owed = amount_owed + v_total
    where id = p_patient_id
      and user_id = v_user_id;
  end if;

  return v_sale_id;
end;
$$;

revoke execute on function public.complete_sale(text, uuid, text, text, text, jsonb)
  from public, anon;
grant execute on function public.complete_sale(text, uuid, text, text, text, jsonb)
  to authenticated;

-- ============================================================================
-- 8. UPDATE void_sale (PRESERVES EXACT SIGNATURE)
-- Locks affected medicines in deterministic order, restores stock, records
-- reversal 'sale_void' movements, and prevents duplicate reversals.
-- ============================================================================
create or replace function public.void_sale(
  p_sale_id uuid,
  p_reason text default ''
)
returns timestamptz
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_sale public.sales%rowtype;
  v_med public.medicines%rowtype;
  v_item record;
  v_lock_med_id uuid;
  v_qty_after integer;
  v_qty_before integer;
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

  -- Lock distinct medicine rows in deterministic UUID order to prevent deadlocks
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
  end loop;

  for v_item in
    select id, medicine_id, medicine_name, batch_number, expiry_date, quantity
    from public.sale_items
    where sale_id = p_sale_id and user_id = v_user_id
    order by id
  loop
    if v_item.medicine_id is not null then
      update public.medicines
      set stock_quantity = stock_quantity + v_item.quantity
      where id = v_item.medicine_id and user_id = v_user_id
      returning * into v_med;

      if found then
        v_qty_after := v_med.stock_quantity;
        v_qty_before := v_qty_after - v_item.quantity;

        perform private.insert_stock_movement(
          v_user_id,
          v_med.id,
          coalesce(nullif(trim(v_item.medicine_name), ''), v_med.name),
          coalesce(nullif(trim(v_item.batch_number), ''), v_med.batch_number),
          coalesce(v_item.expiry_date, v_med.expiry_date),
          'sale_void',
          v_qty_before,
          v_item.quantity,
          v_qty_after,
          p_sale_id,
          'sale',
          v_clean_reason,
          'Reversal of ' || v_sale.receipt_number,
          'sale_void_item:' || v_item.id::text
        );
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
-- 9. NEW ATOMIC RPC: adjust_medicine_stock
-- Handles stock_received, manual_adjustment, damaged, expired, customer_return
-- atomically with row locks, sign validation, non-negative balance protection,
-- and idempotency_key deduplication to prevent duplicate movements on retry.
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
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_med public.medicines%rowtype;
  v_existing public.stock_movements%rowtype;
  v_clean_key text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_qty_before integer;
  v_qty_after integer;
  v_batch text;
  v_expiry date;
  v_ref_type text;
  v_default_reason text;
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

  -- Lock the medicine row FIRST so concurrent retries with the same
  -- idempotency_key serialize strictly and never double-apply stock changes.
  select * into v_med
  from public.medicines
  where id = p_medicine_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Medicine not found in this pharmacy';
  end if;

  -- Idempotency check (after row lock): if already recorded, return existing movement
  if v_clean_key is not null then
    select * into v_existing
    from public.stock_movements
    where user_id = v_user_id
      and idempotency_key = v_clean_key;

    if found then
      return jsonb_build_object(
        'movement_id', v_existing.id,
        'medicine_id', v_med.id,
        'stock_quantity', v_med.stock_quantity,
        'quantity_before', v_existing.quantity_before,
        'quantity_changed', v_existing.quantity_changed,
        'quantity_after', v_existing.quantity_after,
        'duplicate', true
      );
    end if;
  end if;

  v_qty_before := v_med.stock_quantity;
  v_qty_after := v_qty_before + p_quantity_change;

  if v_qty_after < 0 then
    raise exception 'Not enough stock for % (available: %, attempted change: %)',
      v_med.name, v_qty_before, p_quantity_change;
  end if;

  v_batch := case
    when p_movement_type = 'stock_received' and nullif(trim(coalesce(p_new_batch_number, '')), '') is not null
      then trim(p_new_batch_number)
    else v_med.batch_number
  end;

  v_expiry := case
    when p_movement_type = 'stock_received' and p_new_expiry_date is not null
      then p_new_expiry_date
    else v_med.expiry_date
  end;

  update public.medicines
  set
    stock_quantity = v_qty_after,
    batch_number = v_batch,
    expiry_date = v_expiry
  where id = v_med.id and user_id = v_user_id;

  v_ref_type := case p_movement_type
    when 'stock_received' then 'restock'
    when 'manual_adjustment' then 'adjustment'
    when 'damaged' then 'damage'
    when 'expired' then 'expiry'
    when 'customer_return' then 'return'
    else 'adjustment'
  end;

  v_default_reason := case p_movement_type
    when 'stock_received' then 'Stock received'
    when 'manual_adjustment' then 'Manual stock adjustment'
    when 'damaged' then 'Damaged stock removed'
    when 'expired' then 'Expired stock removed'
    when 'customer_return' then 'Customer return'
    else 'Stock update'
  end;

  v_movement_id := private.insert_stock_movement(
    v_user_id,
    v_med.id,
    v_med.name,
    v_batch,
    v_expiry,
    p_movement_type,
    v_qty_before,
    p_quantity_change,
    v_qty_after,
    v_med.id,
    v_ref_type,
    coalesce(nullif(trim(p_reason), ''), v_default_reason),
    coalesce(trim(p_notes), ''),
    v_clean_key
  );

  return jsonb_build_object(
    'movement_id', v_movement_id,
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

commit;

-- ============================================================================
-- VERIFICATION CHECKLIST (RUN AFTER APPLYING IN STAGING/LIVE)
-- 1. Sell 1 unit -> confirm stock_movements row (movement_type='sale', before/changed/after accurate).
-- 2. Receive stock via adjust_medicine_stock -> confirm 'stock_received' row; retry same idempotency_key -> duplicate=true, no extra row.
-- 3. Adjust/damage/expire/return -> confirm signed balance invariant and rejection of negative stock.
-- 4. Void the sale -> confirm reversal 'sale_void' row and restored stock.
-- 5. As authenticated user, attempt INSERT/UPDATE/DELETE directly on stock_movements -> must fail.
-- 6. Run two concurrent sales for the same medicine -> confirm no lost updates or negative stock.
-- ============================================================================
