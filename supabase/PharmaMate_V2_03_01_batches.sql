-- PharmaMate POS - V2.03.01 Batch Foundation (Final SQL Privilege Hardening)
-- Review carefully and take a Supabase database backup before applying.
-- Dependencies: Apply AFTER V2.01 (checkout hardening), V2.02 (stock movements),
-- and V2.02.1 (mandatory adjustment reason).
--
-- DEPLOYMENT ORDER (CONTROLLED FRONTEND-FIRST / MAINTENANCE WINDOW):
--   1. Take a full Supabase database backup.
--   2. Run the read-only pre-flight queries at the bottom of this file.
--   3. Confirm in Supabase Dashboard -> Settings -> Data API that schema
--      `private` is NOT exposed.
--   4. Open a brief maintenance window (pause adding new medicines during cutover).
--   5. Deploy the updated frontend first (uses
--      create_medicine_with_opening_stock() exclusively, omits stock_quantity,
--      batch_number, and expiry_date from post-migration metadata updates,
--      fails closed on unknown migration status, never falls back to direct
--      inserts, and shows a clear retry error if invoked before the SQL/schema
--      cache is ready).
--   6. Have all users refresh open browser tabs so no cached old tab still
--      attempts direct INSERT or sends stock_quantity, batch_number, or
--      expiry_date on metadata edits (which will return 42501 once this SQL
--      is applied).
--   7. Apply this SQL migration once in Supabase SQL Editor and confirm
--      PostgREST has reloaded its schema cache so all 6 public RPCs are visible.
--   8. Run the read-only post-apply verification queries at the bottom, then
--      resume normal medicine creation and close the maintenance window.
--
-- SECURITY MODEL SUMMARY:
--   * Schema `private` has ZERO USAGE for public, anon, and authenticated.
--   * ALL functions in schema `private` have ZERO EXECUTE for public, anon,
--     and authenticated — even if `private` were ever accidentally exposed in
--     PostgREST db_schemas, clients CANNOT invoke any internal helper.
--   * The 6 public business-logic RPCs (create_medicine_with_opening_stock,
--     complete_sale, void_sale, adjust_medicine_stock, archive_medicine,
--     restore_medicine) run as SECURITY DEFINER with pinned
--     `search_path = public, pg_temp`, enforce `auth.uid() IS NOT NULL` at the
--     very top, and scope EVERY query/write explicitly with `user_id = v_user_id`.
--   * `public.medicines` grants NO direct INSERT to public, anon, or
--     authenticated (all creation MUST go through
--     public.create_medicine_with_opening_stock()), preserves SELECT, DELETE
--     (guarded by history trigger), and uses column-level UPDATE grants
--     excluding stock_quantity, batch_number, expiry_date, id, user_id,
--     created_at, updated_at, is_archived, archived_at, and archived_reason,
--     PLUS a defense-in-depth BEFORE UPDATE trigger checking
--     `current_user in ('authenticated', 'anon')` (zero custom GUCs).
--   * `public.medicine_batches` is SELECT-only via RLS for authenticated owners.
--   * `private.prevent_medicine_delete_with_history()` blocks deleting any
--     medicine with sales, stock movements, non-opening batches, or stock history.
--   * Post-migration DO $$ guards verify stock reconciliation, exact 15-arg
--     private.insert_stock_movement (no overload), zero private schema/
--     function privilege leaks, zero client privileges on
--     private.medicine_creation_requests, AND zero direct INSERT privileges on
--     public.medicines for anon/authenticated (including inherited PUBLIC).
--
-- Out of scope (NOT modified in V2.03.01):
--   * Does NOT add supplier delivery tables/RPCs (Phase 3).
--   * Does NOT modify public.record_credit_payment.
--   * Does NOT delete, truncate, or rewrite historical sales, sale_items, or
--     stock_movements (unknown historical batch_id values remain NULL).
--   * Does NOT touch Break Bulk configuration.

begin;

-- ============================================================================
-- 0. PRIVATE SCHEMA — STRICTLY ZERO CLIENT ACCESS
-- Never rely on schema naming alone: explicitly revoke USAGE and all default
-- privileges from public, anon, and authenticated.
-- ============================================================================
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- GLOBAL default-privilege hardening for FUTURE functions created by the
-- executing migration role (`current_user`, typically `postgres` in Supabase
-- SQL Editor / CLI):
--   * A schema-specific `IN SCHEMA private REVOKE EXECUTE ... FROM PUBLIC`
--     CANNOT cancel PostgreSQL's built-in global default EXECUTE grant to
--     PUBLIC (pg_default_acl schema entries are strictly additive over global
--     defaults). Removing `IN SCHEMA` is required to reliably revoke PUBLIC.
--   * CROSS-SCHEMA SCOPE: This global statement affects ALL future functions
--     created by `current_user` in EVERY schema — including `public`,
--     `private`, and any other schema — NOT only `private`.
--   * IMPACT ON PUBLIC RPCS:
--       - Existing functions (e.g. `record_credit_payment`, `handle_new_user`,
--         `set_updated_at`, extension functions) are NOT affected.
--       - All 6 public RPCs in this migration explicitly run
--         `GRANT EXECUTE ... TO authenticated;` after creation.
--       - Future public RPCs created by `current_user` will fail closed
--         (42501) unless the migration explicitly grants EXECUTE to the
--         intended role (`authenticated`, `service_role`, etc.).
--       - Trigger functions do NOT need client EXECUTE privileges.
--       - `service_role` is NOT revoked here.
--   * CREATOR-ROLE LIMITATION: PostgreSQL default privileges apply ONLY to
--     `current_user`. Any other role that creates future functions (e.g.
--     `supabase_admin`, a CI migration role, or a separate DBA role) must
--     apply the same global statement:
--       alter default privileges for role <role_name>
--         revoke execute on functions from public, anon, authenticated;
--   * The extra schema-scoped statement for `anon, authenticated` also strips
--     any additive schema-level default grants on `private` (without relying
--     on an ineffective `IN SCHEMA private ... FROM PUBLIC`).
--   * Existing `private` functions remain explicitly revoked and verified in §12 D.
alter default privileges
  revoke execute on functions from public, anon, authenticated;

alter default privileges in schema private
  revoke execute on functions from anon, authenticated;

-- ============================================================================
-- 0B. IMMUTABLE MEDICINE-CREATION REQUEST SNAPSHOTS (private SCHEMA)
-- Stores the exact 13 normalized request fields for every new medicine created
-- via public.create_medicine_with_opening_stock() so idempotency retries never
-- depend on mutable medicine metadata or live/renamed/deleted supplier records.
-- No historical snapshots are fabricated for pre-migration medicines.
-- ============================================================================
create table if not exists private.medicine_creation_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null check (
    regexp_replace(idempotency_key, '^[[:space:]]+|[[:space:]]+$', '', 'g') <> ''
    and char_length(idempotency_key) between 8 and 128
    and idempotency_key !~ '[[:space:][:cntrl:]]'
    and idempotency_key !~ ':part:[0-9]+$'
  ),
  medicine_id uuid references public.medicines(id) on delete set null,
  -- Complete immutable snapshot of all 13 normalized original request fields:
  req_name text not null,
  req_generic_name text not null,
  req_brand text not null default '',
  req_category text not null,
  req_strength text not null default '',
  req_selling_price numeric(12, 2) not null check (req_selling_price >= 0),
  req_cost_price numeric(12, 2) not null check (req_cost_price >= 0),
  req_initial_stock integer not null check (req_initial_stock >= 0),
  req_batch_number text not null,
  req_expiry_date date not null,
  req_supplier_id uuid, -- intentionally NO FK so supplier deletion never alters snapshot
  req_supplier_name text not null default '',
  req_requires_prescription boolean not null default false,
  created_at timestamptz not null default now(),
  constraint uq_medicine_creation_requests_user_key unique (user_id, idempotency_key)
);

create index if not exists idx_med_creation_requests_medicine_id
  on private.medicine_creation_requests (medicine_id)
  where medicine_id is not null;

revoke all on table private.medicine_creation_requests from public, anon, authenticated;
alter table private.medicine_creation_requests enable row level security;

create or replace function private.enforce_medicine_creation_requests_immutable()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    -- Allow cascading deletion only when the owning auth.users account is deleted
    if not exists (select 1 from auth.users where id = old.user_id) then
      return old;
    end if;
    raise exception 'Medicine creation request snapshots are immutable and cannot be deleted.';
  end if;

  if tg_op = 'UPDATE' then
    -- Permit ONLY Postgres's FK ON DELETE SET NULL clearing of medicine_id
    -- when the medicine row no longer exists and NO other column changed.
    if old.medicine_id is not null
       and new.medicine_id is null
       and old.id is not distinct from new.id
       and old.user_id is not distinct from new.user_id
       and old.idempotency_key is not distinct from new.idempotency_key
       and old.req_name is not distinct from new.req_name
       and old.req_generic_name is not distinct from new.req_generic_name
       and old.req_brand is not distinct from new.req_brand
       and old.req_category is not distinct from new.req_category
       and old.req_strength is not distinct from new.req_strength
       and old.req_selling_price is not distinct from new.req_selling_price
       and old.req_cost_price is not distinct from new.req_cost_price
       and old.req_initial_stock is not distinct from new.req_initial_stock
       and old.req_batch_number is not distinct from new.req_batch_number
       and old.req_expiry_date is not distinct from new.req_expiry_date
       and old.req_supplier_id is not distinct from new.req_supplier_id
       and old.req_supplier_name is not distinct from new.req_supplier_name
       and old.req_requires_prescription is not distinct from new.req_requires_prescription
       and old.created_at is not distinct from new.created_at
       and not exists (select 1 from public.medicines where id = old.medicine_id)
    then
      return new;
    end if;

    raise exception 'Medicine creation request snapshots are immutable and cannot be edited.';
  end if;

  return new;
end;
$$;

revoke execute on function private.enforce_medicine_creation_requests_immutable()
  from public, anon, authenticated;

drop trigger if exists trg_med_creation_requests_immutable on private.medicine_creation_requests;
create trigger trg_med_creation_requests_immutable
  before update or delete on private.medicine_creation_requests
  for each row execute function private.enforce_medicine_creation_requests_immutable();

-- ============================================================================
-- 1. SAFE MEDICINE ARCHIVAL COLUMNS & LEAST-PRIVILEGE COLUMN GRANTS
-- ============================================================================
alter table public.medicines
  add column if not exists is_archived boolean not null default false,
  add column if not exists archived_at timestamptz,
  add column if not exists archived_reason text not null default '';

create index if not exists idx_medicines_user_active
  on public.medicines (user_id, name)
  where is_archived = false;

-- authenticated may SELECT and DELETE (DELETE guarded by history trigger),
-- and may UPDATE ONLY non-batch metadata columns — NEVER stock_quantity,
-- batch_number, expiry_date, id, user_id, created_at, updated_at, is_archived,
-- archived_at, or archived_reason. Aggregate stock_quantity, batch_number, and
-- expiry_date on public.medicines are synchronized exclusively by trusted
-- SECURITY DEFINER helpers (private.sync_medicine_from_batches).
-- Direct INSERT is revoked from public, anon, and authenticated so ALL medicine
-- creation MUST go through public.create_medicine_with_opening_stock(), which
-- enforces validation, atomic opening-batch/audit creation, idempotency, and
-- immutable request snapshots via its SECURITY DEFINER execution context.
revoke all on table public.medicines from public, anon, authenticated;
grant select, delete on table public.medicines to authenticated;
grant update (
  name,
  generic_name,
  brand,
  category,
  strength,
  selling_price,
  cost_price,
  supplier_id,
  supplier_name,
  requires_prescription
) on table public.medicines to authenticated;

-- ============================================================================
-- 2. PUBLIC.MEDICINE_BATCHES (SELECT-ONLY RLS FOR OWNERS)
-- quantity_remaining <= quantity_received is intentionally omitted so upward
-- physical shelf-count recounts on an existing batch are not blocked.
-- ============================================================================
create table if not exists public.medicine_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  medicine_id uuid not null references public.medicines(id) on delete cascade,
  batch_number text not null check (trim(batch_number) <> ''),
  expiry_date date not null,
  quantity_received integer not null check (quantity_received >= 0),
  quantity_remaining integer not null check (quantity_remaining >= 0),
  unit_cost numeric(12, 2) not null default 0 check (unit_cost >= 0),
  selling_price numeric(12, 2) not null default 0 check (selling_price >= 0),
  supplier_id uuid references public.suppliers(id) on delete set null,
  supplier_name text not null default '',
  is_opening_balance boolean not null default false,
  idempotency_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_medicine_batches_user_medicine
  on public.medicine_batches (user_id, medicine_id);

create index if not exists idx_medicine_batches_medicine_expiry
  on public.medicine_batches (medicine_id, expiry_date asc, created_at asc);

create index if not exists idx_medicine_batches_user_expiry
  on public.medicine_batches (user_id, expiry_date asc);

create index if not exists idx_medicine_batches_supplier_id
  on public.medicine_batches (supplier_id)
  where supplier_id is not null;

create unique index if not exists uq_medicine_batches_user_idempotency
  on public.medicine_batches (user_id, idempotency_key)
  where idempotency_key is not null;

create unique index if not exists uq_medicine_batches_opening_per_medicine
  on public.medicine_batches (user_id, medicine_id)
  where is_opening_balance = true;

drop trigger if exists trg_medicine_batches_updated_at on public.medicine_batches;
create trigger trg_medicine_batches_updated_at
  before update on public.medicine_batches
  for each row execute function public.set_updated_at();

revoke all on table public.medicine_batches from public, anon, authenticated;
grant select on table public.medicine_batches to authenticated;

alter table public.medicine_batches enable row level security;

drop policy if exists "medicine_batches_select_own" on public.medicine_batches;
create policy "medicine_batches_select_own" on public.medicine_batches
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- ============================================================================
-- 3. ADDITIVE NULLABLE BATCH_ID COLUMNS (ZERO REWRITE OF HISTORICAL ROWS)
-- ============================================================================
alter table public.sale_items
  add column if not exists batch_id uuid references public.medicine_batches(id) on delete set null;

create index if not exists idx_sale_items_batch_id
  on public.sale_items (batch_id)
  where batch_id is not null;

alter table public.stock_movements
  add column if not exists batch_id uuid references public.medicine_batches(id) on delete set null;

create index if not exists idx_stock_movements_batch_id
  on public.stock_movements (batch_id)
  where batch_id is not null;

-- ============================================================================
-- 4. UPDATE STOCK MOVEMENTS IMMUTABILITY TRIGGER FOR NULLABLE BATCH_ID
-- ============================================================================
create or replace function private.enforce_stock_movements_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_medicine_cleared boolean;
  v_batch_cleared boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'Stock movement records are immutable and cannot be deleted.';
  end if;

  if tg_op = 'UPDATE' then
    v_medicine_cleared := (old.medicine_id is not null and new.medicine_id is null);
    v_batch_cleared := (old.batch_id is not null and new.batch_id is null);

    if (v_medicine_cleared or v_batch_cleared)
       and (v_medicine_cleared or old.medicine_id is not distinct from new.medicine_id)
       and (v_batch_cleared or old.batch_id is not distinct from new.batch_id)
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
       and (not v_medicine_cleared or not exists (
         select 1 from public.medicines where id = old.medicine_id
       ))
       and (not v_batch_cleared or not exists (
         select 1 from public.medicine_batches where id = old.batch_id
       ))
    then
      return new;
    end if;

    raise exception 'Stock movement records are immutable and cannot be edited.';
  end if;

  return new;
end;
$$;

revoke execute on function private.enforce_stock_movements_immutable()
  from public, anon, authenticated;

drop trigger if exists trg_stock_movements_immutable on public.stock_movements;
create trigger trg_stock_movements_immutable
  before update or delete on public.stock_movements
  for each row execute function private.enforce_stock_movements_immutable();

-- ============================================================================
-- 5. PREVENT DELETING MEDICINES WITH SALES, MOVEMENTS, OR BATCH HISTORY
-- Allows ONLY: (a) auth.users cascade when an account is deleted, OR
-- (b) deleting a completely unused 0-stock medicine typo.
-- ============================================================================
create or replace function private.prevent_medicine_delete_with_history()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from auth.users where id = old.user_id) then
    return old;
  end if;

  if exists (select 1 from public.sale_items where medicine_id = old.id)
     or exists (select 1 from public.stock_movements where medicine_id = old.id)
     or exists (
       select 1
       from public.medicine_batches
       where medicine_id = old.id
         and (
           is_opening_balance = false
           or quantity_received > 0
           or quantity_remaining > 0
         )
     )
  then
    raise exception
      'This medicine has stock or transaction history and cannot be permanently deleted. Archive it instead to hide it from POS while keeping all records intact.';
  end if;

  return old;
end;
$$;

revoke execute on function private.prevent_medicine_delete_with_history()
  from public, anon, authenticated;

drop trigger if exists trg_medicines_prevent_delete_with_history on public.medicines;
create trigger trg_medicines_prevent_delete_with_history
  before delete on public.medicines
  for each row execute function private.prevent_medicine_delete_with_history();

-- ============================================================================
-- 6. STOCK & BATCH-SUMMARY DEFENSE-IN-DEPTH TRIGGER (ZERO CUSTOM GUCS)
-- Primary boundary: column-level REVOKE UPDATE on stock_quantity, batch_number,
-- and expiry_date (§1).
-- Secondary boundary: NOT SECURITY DEFINER, so current_user is the real
-- executing role ('authenticated'/'anon' if called directly; function owner
-- e.g. 'postgres' when called inside trusted SECURITY DEFINER helpers such as
-- private.sync_medicine_from_batches). Cannot be bypassed via set_config().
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
-- 7. INTERNAL PRIVATE HELPERS — ZERO EXECUTE FOR public, anon, authenticated
-- Called exclusively by the SECURITY DEFINER public RPCs below (and triggers).
-- ============================================================================
create or replace function private.set_medicine_archived(
  p_user_id uuid,
  p_medicine_id uuid,
  p_archive boolean,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_auth_uid uuid := auth.uid();
  v_med public.medicines%rowtype;
  v_clean_reason text := regexp_replace(
    coalesce(p_reason, ''),
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
  );
  v_archived_at timestamptz;
begin
  if v_auth_uid is null or p_user_id is null or v_auth_uid <> p_user_id then
    raise exception 'Not authorized to update medicine status';
  end if;

  select * into v_med
  from public.medicines
  where id = p_medicine_id
    and user_id = p_user_id
  for update;

  if not found then
    raise exception 'Medicine not found in this pharmacy';
  end if;

  if p_archive then
    v_archived_at := coalesce(v_med.archived_at, now());
    update public.medicines
    set
      is_archived = true,
      archived_at = v_archived_at,
      archived_reason = coalesce(nullif(v_clean_reason, ''), 'Archived by pharmacist')
    where id = p_medicine_id
      and user_id = p_user_id;
  else
    update public.medicines
    set
      is_archived = false,
      archived_at = null,
      archived_reason = ''
    where id = p_medicine_id
      and user_id = p_user_id;
    v_archived_at := null;
  end if;

  return jsonb_build_object(
    'medicine_id', p_medicine_id,
    'is_archived', p_archive,
    'archived_at', v_archived_at,
    'archived_reason', case when p_archive then coalesce(nullif(v_clean_reason, ''), 'Archived by pharmacist') else '' end
  );
end;
$$;

revoke execute on function private.set_medicine_archived(uuid, uuid, boolean, text)
  from public, anon, authenticated;

create or replace function private.sync_medicine_from_batches(
  p_user_id uuid,
  p_medicine_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_total_remaining integer;
  v_display_batch text;
  v_display_expiry date;
begin
  if p_user_id is null or p_medicine_id is null then
    raise exception 'user_id and medicine_id are required to sync stock';
  end if;

  perform 1
  from public.medicines
  where id = p_medicine_id
    and user_id = p_user_id
  for update;

  if not found then
    return 0;
  end if;

  select coalesce(sum(quantity_remaining), 0)::integer
    into v_total_remaining
  from public.medicine_batches
  where user_id = p_user_id
    and medicine_id = p_medicine_id;

  select batch_number, expiry_date
    into v_display_batch, v_display_expiry
  from public.medicine_batches
  where user_id = p_user_id
    and medicine_id = p_medicine_id
  order by
    case
      when quantity_remaining > 0 and expiry_date >= current_date then 0
      when quantity_remaining > 0 then 1
      else 2
    end asc,
    case when quantity_remaining > 0 then expiry_date end asc,
    created_at desc,
    id asc
  limit 1;

  if found then
    update public.medicines
    set
      stock_quantity = v_total_remaining,
      batch_number = v_display_batch,
      expiry_date = v_display_expiry
    where id = p_medicine_id
      and user_id = p_user_id;
  else
    update public.medicines
    set stock_quantity = 0
    where id = p_medicine_id
      and user_id = p_user_id;
  end if;

  return v_total_remaining;
end;
$$;

revoke execute on function private.sync_medicine_from_batches(uuid, uuid)
  from public, anon, authenticated;

create or replace function private.batch_apply_delta(
  p_user_id uuid,
  p_medicine_id uuid,
  p_batch_id uuid,
  p_delta integer,
  p_increase_received boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_auth_uid uuid := auth.uid();
  v_batch public.medicine_batches%rowtype;
  v_agg_before integer;
  v_agg_after integer;
begin
  if v_auth_uid is null or p_user_id is null or v_auth_uid <> p_user_id then
    raise exception 'Not authorized to update batch stock';
  end if;

  if p_delta is null or p_delta = 0 then
    raise exception 'Batch quantity delta cannot be zero';
  end if;

  select stock_quantity into v_agg_before
  from public.medicines
  where id = p_medicine_id
    and user_id = p_user_id
  for update;

  if not found then
    raise exception 'Medicine not found in this pharmacy';
  end if;

  select * into v_batch
  from public.medicine_batches
  where id = p_batch_id
    and medicine_id = p_medicine_id
    and user_id = p_user_id
  for update;

  if not found then
    raise exception 'Batch not found for this medicine';
  end if;

  if v_batch.quantity_remaining + p_delta < 0 then
    raise exception 'Not enough stock in batch % (available: %, attempted change: %)',
      v_batch.batch_number, v_batch.quantity_remaining, p_delta;
  end if;

  update public.medicine_batches
  set
    quantity_remaining = quantity_remaining + p_delta,
    quantity_received = case
      when p_increase_received and p_delta > 0 then quantity_received + p_delta
      else quantity_received
    end
  where id = p_batch_id
    and medicine_id = p_medicine_id
    and user_id = p_user_id;

  v_agg_after := private.sync_medicine_from_batches(p_user_id, p_medicine_id);

  return jsonb_build_object(
    'batch_id', v_batch.id,
    'batch_number', v_batch.batch_number,
    'expiry_date', v_batch.expiry_date,
    'agg_before', v_agg_before,
    'agg_after', v_agg_after
  );
end;
$$;

revoke execute on function private.batch_apply_delta(uuid, uuid, uuid, integer, boolean)
  from public, anon, authenticated;

create or replace function private.batch_receive_stock(
  p_user_id uuid,
  p_medicine_id uuid,
  p_batch_number text,
  p_expiry_date date,
  p_quantity integer,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_auth_uid uuid := auth.uid();
  v_med public.medicines%rowtype;
  v_batch public.medicine_batches%rowtype;
  v_clean_batch text;
  v_clean_expiry date;
  v_batch_idem text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_agg_before integer;
  v_agg_after integer;
begin
  if v_auth_uid is null or p_user_id is null or v_auth_uid <> p_user_id then
    raise exception 'Not authorized to receive batch stock';
  end if;

  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Received quantity must be greater than zero';
  end if;

  select * into v_med
  from public.medicines
  where id = p_medicine_id
    and user_id = p_user_id
  for update;

  if not found then
    raise exception 'Medicine not found in this pharmacy';
  end if;

  v_agg_before := v_med.stock_quantity;
  v_clean_batch := coalesce(
    nullif(trim(coalesce(p_batch_number, '')), ''),
    nullif(trim(v_med.batch_number), ''),
    'OPENING-BATCH'
  );
  v_clean_expiry := coalesce(p_expiry_date, v_med.expiry_date);

  select * into v_batch
  from public.medicine_batches
  where user_id = p_user_id
    and medicine_id = p_medicine_id
    and lower(trim(batch_number)) = lower(v_clean_batch)
    and expiry_date = v_clean_expiry
  order by created_at asc, id asc
  limit 1
  for update;

  if found then
    update public.medicine_batches
    set
      quantity_received = quantity_received + p_quantity,
      quantity_remaining = quantity_remaining + p_quantity
    where id = v_batch.id
      and user_id = p_user_id;
  else
    insert into public.medicine_batches (
      user_id,
      medicine_id,
      batch_number,
      expiry_date,
      quantity_received,
      quantity_remaining,
      unit_cost,
      selling_price,
      supplier_id,
      supplier_name,
      is_opening_balance,
      idempotency_key
    )
    values (
      p_user_id,
      p_medicine_id,
      v_clean_batch,
      v_clean_expiry,
      p_quantity,
      p_quantity,
      v_med.cost_price,
      v_med.selling_price,
      v_med.supplier_id,
      coalesce(trim(v_med.supplier_name), ''),
      false,
      case when v_batch_idem is not null then 'adj_batch:' || v_batch_idem else null end
    )
    on conflict (user_id, idempotency_key)
      where idempotency_key is not null
    do nothing
    returning * into v_batch;

    if not found then
      select * into v_batch
      from public.medicine_batches
      where user_id = p_user_id
        and idempotency_key = 'adj_batch:' || v_batch_idem;

      if not found or v_batch.medicine_id <> p_medicine_id then
        raise exception 'Idempotency key conflict while receiving batch stock.';
      end if;
    end if;
  end if;

  v_agg_after := private.sync_medicine_from_batches(p_user_id, p_medicine_id);

  return jsonb_build_object(
    'batch_id', v_batch.id,
    'batch_number', v_batch.batch_number,
    'expiry_date', v_batch.expiry_date,
    'agg_before', v_agg_before,
    'agg_after', v_agg_after
  );
end;
$$;

revoke execute on function private.batch_receive_stock(uuid, uuid, text, date, integer, text)
  from public, anon, authenticated;

-- ============================================================================
-- 8. REPLACE 14-ARG private.insert_stock_movement WITH 15-ARG VERSION
-- ZERO EXECUTE for public, anon, and authenticated!
-- ============================================================================
drop function if exists private.insert_stock_movement(
  uuid, uuid, text, text, date, text, integer, integer, integer, uuid, text, text, text, text
);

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
  p_idempotency_key text default null,
  p_batch_id uuid default null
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

  if p_batch_id is not null then
    perform 1
    from public.medicine_batches
    where id = p_batch_id
      and medicine_id = p_medicine_id
      and user_id = p_user_id;

    if not found then
      raise exception 'Batch not found for this medicine in this pharmacy';
    end if;
  end if;

  insert into public.stock_movements (
    user_id,
    medicine_id,
    batch_id,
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
    p_batch_id,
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
  uuid, uuid, text, text, date, text, integer, integer, integer, uuid, text, text, text, text, uuid
) from public, anon, authenticated;

-- ============================================================================
-- 9. NEW MEDICINE CREATION TRIGGERS (ALPHABETICAL ORDER: 'c' < 'i')
-- ============================================================================
create or replace function private.create_initial_medicine_batch()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.medicine_batches (
    user_id,
    medicine_id,
    batch_number,
    expiry_date,
    quantity_received,
    quantity_remaining,
    unit_cost,
    selling_price,
    supplier_id,
    supplier_name,
    is_opening_balance,
    idempotency_key
  )
  values (
    new.user_id,
    new.id,
    coalesce(nullif(trim(new.batch_number), ''), 'OPENING-BATCH'),
    new.expiry_date,
    new.stock_quantity,
    new.stock_quantity,
    new.cost_price,
    new.selling_price,
    new.supplier_id,
    coalesce(trim(new.supplier_name), ''),
    true,
    'opening_batch:' || new.id::text
  )
  on conflict (user_id, idempotency_key)
    where idempotency_key is not null
  do nothing;

  return new;
end;
$$;

revoke execute on function private.create_initial_medicine_batch()
  from public, anon, authenticated;

drop trigger if exists trg_medicines_create_opening_batch on public.medicines;
create trigger trg_medicines_create_opening_batch
  after insert on public.medicines
  for each row execute function private.create_initial_medicine_batch();

-- Call site 1 of 6 for 15-arg private.insert_stock_movement
create or replace function private.log_initial_medicine_stock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_opening_batch_id uuid;
  v_movement_id uuid;
begin
  if new.stock_quantity > 0 and auth.uid() is not null and auth.uid() = new.user_id then
    select id into v_opening_batch_id
    from public.medicine_batches
    where user_id = new.user_id
      and medicine_id = new.id
      and is_opening_balance = true
    limit 1;

    v_movement_id := private.insert_stock_movement(
      new.user_id,
      new.id,
      new.name,
      coalesce(nullif(trim(new.batch_number), ''), 'OPENING-BATCH'),
      new.expiry_date,
      'initial_stock',
      0,
      new.stock_quantity,
      new.stock_quantity,
      new.id,
      'medicine',
      'Opening stock for new batch',
      '',
      'initial_stock:' || new.id::text,
      v_opening_batch_id
    );

    if v_movement_id is null then
      raise exception 'Failed to record initial stock movement audit entry.';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function private.log_initial_medicine_stock()
  from public, anon, authenticated;

drop trigger if exists trg_medicines_initial_stock_movement on public.medicines;
create trigger trg_medicines_initial_stock_movement
  after insert on public.medicines
  for each row execute function private.log_initial_medicine_stock();

-- ============================================================================
-- 10. BACKFILL EXISTING MEDICINES (IDEMPOTENT, ZERO FABRICATED DELIVERIES)
-- ============================================================================
insert into public.medicine_batches (
  user_id,
  medicine_id,
  batch_number,
  expiry_date,
  quantity_received,
  quantity_remaining,
  unit_cost,
  selling_price,
  supplier_id,
  supplier_name,
  is_opening_balance,
  idempotency_key
)
select
  m.user_id,
  m.id,
  coalesce(nullif(trim(m.batch_number), ''), 'OPENING-BATCH'),
  m.expiry_date,
  m.stock_quantity,
  m.stock_quantity,
  m.cost_price,
  m.selling_price,
  m.supplier_id,
  coalesce(trim(m.supplier_name), ''),
  true,
  'opening_batch:' || m.id::text
from public.medicines m
where not exists (
  select 1
  from public.medicine_batches mb
  where mb.user_id = m.user_id
    and mb.medicine_id = m.id
)
on conflict (user_id, idempotency_key)
  where idempotency_key is not null
do nothing;

-- ============================================================================
-- 11. PUBLIC RPCS (SECURITY DEFINER + STRICT auth.uid() & user_id ISOLATION)
-- Because authenticated has ZERO USAGE on `private` and ZERO EXECUTE on any
-- private helper, these 6 public RPCs are the ONLY sanctioned mutation gateway.
-- ============================================================================

create or replace function public.create_medicine_with_opening_stock(
  p_name text,
  p_generic_name text,
  p_brand text,
  p_category text,
  p_strength text,
  p_selling_price numeric,
  p_cost_price numeric,
  p_initial_stock integer,
  p_batch_number text,
  p_expiry_date date,
  p_supplier_id uuid default null,
  p_supplier_name text default '',
  p_requires_prescription boolean default false,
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
  v_clean_batch text := regexp_replace(coalesce(p_batch_number, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_req_supplier_name text := regexp_replace(coalesce(p_supplier_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_db_supplier_name text;
  v_clean_key text := nullif(regexp_replace(coalesce(p_idempotency_key, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  v_selling_price numeric(12, 2);
  v_cost_price numeric(12, 2);
  v_requires_rx boolean := coalesce(p_requires_prescription, false);
  v_med public.medicines%rowtype;
  v_opening_batch public.medicine_batches%rowtype;
  v_req_snapshot private.medicine_creation_requests%rowtype;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  -- Idempotency key is REQUIRED for atomic medicine creation
  if v_clean_key is null then
    raise exception 'Idempotency key is required.';
  end if;

  if char_length(v_clean_key) < 8 or char_length(v_clean_key) > 128 then
    raise exception 'Idempotency key must be between 8 and 128 characters.';
  end if;

  if v_clean_key ~ '[[:space:][:cntrl:]]' or v_clean_key ~ ':part:[0-9]+$' then
    raise exception 'Invalid idempotency key format.';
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

  if p_selling_price is null or p_selling_price < 0 then
    raise exception 'Selling price must be 0 or more.';
  end if;

  if p_cost_price is null or p_cost_price < 0 then
    raise exception 'Cost price must be 0 or more.';
  end if;

  v_selling_price := round(p_selling_price, 2);
  v_cost_price := round(p_cost_price, 2);

  if p_initial_stock is null or p_initial_stock < 0 then
    raise exception 'Opening stock quantity must be a whole number of 0 or more.';
  end if;

  if v_clean_batch = '' then
    raise exception 'Batch Number is required.';
  end if;

  if p_expiry_date is null then
    raise exception 'Expiry Date is required.';
  end if;

  -- Serialize concurrent requests sharing (user_id, idempotency_key) FIRST,
  -- BEFORE querying public.suppliers or public.medicines.
  perform pg_advisory_xact_lock(
    hashtextextended(v_user_id::text || ':create_med_idem:' || v_clean_key, 0)
  );

  -- Compare against the IMMUTABLE original request snapshot (independent of
  -- later medicine edits or supplier renames/deletions).
  select * into v_req_snapshot
  from private.medicine_creation_requests
  where user_id = v_user_id
    and idempotency_key = v_clean_key;

  if found then
    if lower(v_req_snapshot.req_name) is distinct from lower(v_clean_name)
       or lower(v_req_snapshot.req_generic_name) is distinct from lower(v_clean_generic)
       or lower(v_req_snapshot.req_brand) is distinct from lower(v_clean_brand)
       or v_req_snapshot.req_category is distinct from p_category
       or lower(v_req_snapshot.req_strength) is distinct from lower(v_clean_strength)
       or v_req_snapshot.req_selling_price is distinct from v_selling_price
       or v_req_snapshot.req_cost_price is distinct from v_cost_price
       or v_req_snapshot.req_initial_stock is distinct from p_initial_stock
       or lower(v_req_snapshot.req_batch_number) is distinct from lower(v_clean_batch)
       or v_req_snapshot.req_expiry_date is distinct from p_expiry_date
       or v_req_snapshot.req_supplier_id is distinct from p_supplier_id
       or lower(v_req_snapshot.req_supplier_name) is distinct from lower(v_req_supplier_name)
       or v_req_snapshot.req_requires_prescription is distinct from v_requires_rx
    then
      raise exception 'Idempotency key was already used with different medicine details.';
    end if;

    if v_req_snapshot.medicine_id is null then
      raise exception 'Idempotency key conflict: original medicine record no longer exists.';
    end if;

    select * into v_med
    from public.medicines
    where id = v_req_snapshot.medicine_id
      and user_id = v_user_id;

    if not found then
      raise exception 'Idempotency key conflict: original medicine record no longer exists.';
    end if;

    return to_jsonb(v_med);
  end if;

  -- New creation only: verify supplier ownership and resolve authoritative name
  v_db_supplier_name := v_req_supplier_name;
  if p_supplier_id is not null then
    select regexp_replace(coalesce(name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g')
      into v_db_supplier_name
    from public.suppliers
    where id = p_supplier_id
      and user_id = v_user_id;

    if not found then
      raise exception 'Selected supplier not found in this pharmacy.';
    end if;
  end if;

  -- AFTER INSERT triggers run alphabetically inside this same transaction:
  --   1) trg_medicines_create_opening_batch  -> creates opening batch (incl. 0-stock)
  --   2) trg_medicines_initial_stock_movement -> logs initial_stock iff p_initial_stock > 0
  insert into public.medicines (
    user_id,
    name,
    generic_name,
    brand,
    category,
    strength,
    selling_price,
    cost_price,
    stock_quantity,
    batch_number,
    expiry_date,
    supplier_id,
    supplier_name,
    requires_prescription
  )
  values (
    v_user_id,
    v_clean_name,
    v_clean_generic,
    v_clean_brand,
    p_category,
    v_clean_strength,
    v_selling_price,
    v_cost_price,
    p_initial_stock,
    v_clean_batch,
    p_expiry_date,
    p_supplier_id,
    coalesce(v_db_supplier_name, ''),
    v_requires_rx
  )
  returning * into v_med;

  -- Verify opening batch was created accurately (rolls back entire tx on anomaly)
  select * into v_opening_batch
  from public.medicine_batches
  where user_id = v_user_id
    and medicine_id = v_med.id
    and is_opening_balance = true
  for update;

  if not found or v_opening_batch.quantity_remaining <> p_initial_stock then
    raise exception 'Failed to initialize opening batch for new medicine.';
  end if;

  if p_initial_stock > 0 then
    if not exists (
      select 1
      from public.stock_movements
      where user_id = v_user_id
        and medicine_id = v_med.id
        and batch_id = v_opening_batch.id
        and movement_type = 'initial_stock'
        and quantity_changed = p_initial_stock
        and quantity_after = p_initial_stock
        and idempotency_key = 'initial_stock:' || v_med.id::text
    ) then
      raise exception 'Failed to record opening stock movement audit entry.';
    end if;
  end if;

  -- Store immutable snapshot of all 13 normalized request fields atomically
  insert into private.medicine_creation_requests (
    user_id,
    idempotency_key,
    medicine_id,
    req_name,
    req_generic_name,
    req_brand,
    req_category,
    req_strength,
    req_selling_price,
    req_cost_price,
    req_initial_stock,
    req_batch_number,
    req_expiry_date,
    req_supplier_id,
    req_supplier_name,
    req_requires_prescription
  )
  values (
    v_user_id,
    v_clean_key,
    v_med.id,
    v_clean_name,
    v_clean_generic,
    v_clean_brand,
    p_category,
    v_clean_strength,
    v_selling_price,
    v_cost_price,
    p_initial_stock,
    v_clean_batch,
    p_expiry_date,
    p_supplier_id,
    v_req_supplier_name,
    v_requires_rx
  );

  return to_jsonb(v_med);
end;
$$;

revoke execute on function public.create_medicine_with_opening_stock(
  text, text, text, text, text, numeric, numeric, integer, text, date, uuid, text, boolean, text
) from public, anon;
grant execute on function public.create_medicine_with_opening_stock(
  text, text, text, text, text, numeric, numeric, integer, text, date, uuid, text, boolean, text
) to authenticated;

create or replace function public.archive_medicine(
  p_medicine_id uuid,
  p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;
  return private.set_medicine_archived(v_user_id, p_medicine_id, true, p_reason);
end;
$$;

revoke execute on function public.archive_medicine(uuid, text) from public, anon;
grant execute on function public.archive_medicine(uuid, text) to authenticated;

create or replace function public.restore_medicine(
  p_medicine_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;
  return private.set_medicine_archived(v_user_id, p_medicine_id, false, '');
end;
$$;

revoke execute on function public.restore_medicine(uuid) from public, anon;
grant execute on function public.restore_medicine(uuid) to authenticated;

-- Call site 2 of 6 for 15-arg private.insert_stock_movement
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
security definer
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
  v_batch public.medicine_batches%rowtype;
  v_medicine_id uuid;
  v_qty integer;
  v_required_qty bigint;
  v_batch_count bigint;
  v_total_batch_stock bigint;
  v_sellable_batch_stock bigint;
  v_remaining_to_allocate integer;
  v_take integer;
  v_delta_res jsonb;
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

    if v_med.is_archived then
      raise exception '% is archived and cannot be sold. Restore it from Medicines first.', v_med.name;
    end if;

    perform 1
    from public.medicine_batches
    where medicine_id = v_medicine_id
      and user_id = v_user_id
    order by expiry_date asc, created_at asc, id asc
    for update;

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
        v_med.name, v_required_qty;
    end if;

    if v_sellable_batch_stock < v_required_qty then
      raise exception 'Not enough non-expired stock for % (available: %, requested: %)',
        v_med.name, v_sellable_batch_stock, v_required_qty;
    end if;

    if v_med.requires_prescription then
      v_has_rx := true;
    end if;
  end loop;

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
    0,
    0,
    0,
    0
  )
  returning id into v_sale_id;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_medicine_id := (v_item->>'medicine_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;
    v_remaining_to_allocate := v_qty;

    select * into v_med
    from public.medicines
    where id = v_medicine_id
      and user_id = v_user_id;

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
      exit when v_remaining_to_allocate <= 0;
      v_take := least(v_remaining_to_allocate, v_batch.quantity_remaining);

      v_delta_res := private.batch_apply_delta(
        v_user_id,
        v_med.id,
        v_batch.id,
        -v_take,
        false
      );

      v_line_total := round(v_med.selling_price * v_take, 2);
      v_total := v_total + v_line_total;
      v_profit := v_profit + round((v_med.selling_price - v_batch.unit_cost) * v_take, 2);
      v_items_count := v_items_count + v_take;

      insert into public.sale_items (
        user_id, sale_id, medicine_id, batch_id, medicine_name, generic_name,
        strength, batch_number, expiry_date, dosage_instruction,
        quantity, unit_price, unit_cost, line_total, requires_prescription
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
        v_take,
        v_med.selling_price,
        v_batch.unit_cost,
        v_line_total,
        v_med.requires_prescription
      )
      returning id into v_sale_item_id;

      if private.insert_stock_movement(
        v_user_id,
        v_med.id,
        v_med.name,
        v_batch.batch_number,
        v_batch.expiry_date,
        'sale',
        (v_delta_res->>'agg_before')::integer,
        -v_take,
        (v_delta_res->>'agg_after')::integer,
        v_sale_id,
        'sale',
        'Sale ' || v_clean_receipt,
        coalesce(trim(v_item->>'dosage_instruction'), ''),
        'sale_item:' || v_sale_item_id::text,
        v_batch.id
      ) is null then
        raise exception 'Failed to record stock movement audit entry for sale item.';
      end if;

      v_remaining_to_allocate := v_remaining_to_allocate - v_take;
    end loop;

    if v_remaining_to_allocate > 0 then
      raise exception 'Could not allocate full quantity for % across non-expired batches', v_med.name;
    end if;
  end loop;

  update public.sales
  set
    total_amount = v_total,
    total_profit = v_profit,
    items_count = v_items_count,
    credit_paid = case when v_is_credit then 0 else v_total end
  where id = v_sale_id
    and user_id = v_user_id;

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

-- Call site 3 of 6 for 15-arg private.insert_stock_movement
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
    select id, medicine_id, batch_id, medicine_name, batch_number, expiry_date, quantity
    from public.sale_items
    where sale_id = p_sale_id and user_id = v_user_id
    order by id
  loop
    if v_item.medicine_id is not null then
      select * into v_med
      from public.medicines
      where id = v_item.medicine_id and user_id = v_user_id;

      if found then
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

        v_delta_res := private.batch_apply_delta(
          v_user_id,
          v_med.id,
          v_target_batch.id,
          v_item.quantity,
          false
        );

        if v_has_exact_batch then
          v_movement_batch_id := v_target_batch.id;
          v_movement_notes := 'Reversal of ' || v_sale.receipt_number;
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
          v_item.quantity,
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

-- Call sites 4, 5, and 6 of 6 for 15-arg private.insert_stock_movement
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

  -- Global per-(user, idempotency_key) transaction-level advisory lock FIRST.
  -- Serializes concurrent requests using the same key even when they target
  -- DIFFERENT medicine_ids, preventing cross-medicine silent batch mutations.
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

        -- Order deterministically by internal slice index (1, 2, 3...) because
        -- all slices in a single transaction share the exact same created_at().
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

  -- Call site 4 of 6: stock_received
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
      (v_delta_res->>'batch_id')::uuid
    );

    if v_first_movement_id is null then
      raise exception 'Failed to record stock movement audit entry (duplicate idempotency key).';
    end if;

  -- Call site 5 of 6: positive adjustment / customer_return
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

  -- Call site 6 of 6: negative adjustment / damaged / expired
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
-- 12. POST-MIGRATION RECONCILIATION, OVERLOAD & PRIVILEGE LEAK GUARDS
-- Aborts and rolls back the entire transaction if ANY invariant fails.
-- ============================================================================
do $$
declare
  v_mismatches bigint;
  v_insert_mv_count bigint;
  v_insert_mv_args integer;
  v_leaked_private_fns bigint;
begin
  -- A) Batch total reconciliation
  select count(*) into v_mismatches
  from (
    select
      m.id,
      m.stock_quantity,
      coalesce(sum(mb.quantity_remaining), 0) as batch_total
    from public.medicines m
    left join public.medicine_batches mb
      on mb.medicine_id = m.id
     and mb.user_id = m.user_id
    group by m.id, m.stock_quantity
    having m.stock_quantity <> coalesce(sum(mb.quantity_remaining), 0)
  ) diff;

  if v_mismatches > 0 then
    raise exception
      'V2.03.01 aborted: % medicine(s) have batch totals that do not match medicines.stock_quantity.',
      v_mismatches;
  end if;

  -- B) Exactly ONE ordinary function private.insert_stock_movement (15 args)
  select count(*), coalesce(max(p.pronargs), 0)
    into v_insert_mv_count, v_insert_mv_args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f'
    and n.nspname = 'private'
    and p.proname = 'insert_stock_movement';

  if v_insert_mv_count <> 1 or v_insert_mv_args <> 15 then
    raise exception
      'V2.03.01 aborted: expected exactly 1 private.insert_stock_movement with 15 args (found %, args=%).',
      v_insert_mv_count, v_insert_mv_args;
  end if;

  -- C) Confirm ZERO client USAGE on schema private
  if has_schema_privilege('anon', 'private', 'USAGE')
     or has_schema_privilege('authenticated', 'private', 'USAGE')
  then
    raise exception
      'V2.03.01 aborted: anon or authenticated still has USAGE privilege on schema private.';
  end if;

  -- D) Confirm ZERO client EXECUTE on any ordinary function in schema private
  select count(*) into v_leaked_private_fns
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f'
    and n.nspname = 'private'
    and (
      has_function_privilege('anon', p.oid, 'EXECUTE')
      or has_function_privilege('authenticated', p.oid, 'EXECUTE')
    );

  if v_leaked_private_fns > 0 then
    raise exception
      'V2.03.01 aborted: % function(s) in schema private are still executable by anon or authenticated.',
      v_leaked_private_fns;
  end if;

  -- E) Confirm create_medicine_with_opening_stock exists with exact 14 args
  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f'
      and n.nspname = 'public'
      and p.proname = 'create_medicine_with_opening_stock'
      and p.pronargs = 14
  ) then
    raise exception
      'V2.03.01 aborted: public.create_medicine_with_opening_stock(14 args) missing.';
  end if;

  -- F) Confirm private.medicine_creation_requests has zero client privileges
  if has_table_privilege('anon', 'private.medicine_creation_requests', 'SELECT')
     or has_table_privilege('authenticated', 'private.medicine_creation_requests', 'SELECT')
     or has_table_privilege('authenticated', 'private.medicine_creation_requests', 'INSERT')
     or has_table_privilege('authenticated', 'private.medicine_creation_requests', 'UPDATE')
     or has_table_privilege('authenticated', 'private.medicine_creation_requests', 'DELETE')
  then
    raise exception
      'V2.03.01 aborted: client roles must not hold privileges on private.medicine_creation_requests.';
  end if;

  -- G) Confirm anon and authenticated cannot INSERT directly into public.medicines
  --    at table level OR on any individual column (has_table_privilege and
  --    has_column_privilege detect direct grants, PUBLIC grants, AND privileges
  --    inherited through role membership; column_privileges catches stray grants).
  if has_table_privilege('anon', 'public.medicines', 'INSERT')
     or has_table_privilege('authenticated', 'public.medicines', 'INSERT')
     or exists (
       select 1
       from information_schema.column_privileges cp
       where cp.table_schema = 'public'
         and cp.table_name = 'medicines'
         and cp.privilege_type = 'INSERT'
         and cp.grantee in ('PUBLIC', 'anon', 'authenticated')
     )
     or exists (
       select 1
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname = 'medicines'
         and a.attnum > 0
         and not a.attisdropped
         and (
           has_column_privilege('anon', c.oid, a.attnum, 'INSERT')
           or has_column_privilege('authenticated', c.oid, a.attnum, 'INSERT')
         )
     )
  then
    raise exception
      'V2.03.01 aborted: anon or authenticated must not have direct table- or column-level INSERT privilege on public.medicines.';
  end if;

  -- H) Confirm anon and authenticated cannot UPDATE stock_quantity, batch_number,
  --    expiry_date, archival columns, or identity/timestamp columns on
  --    public.medicines (table-level, explicit column_privileges, AND effective
  --    has_column_privilege across role memberships), AND confirm the defense-in-depth
  --    BEFORE UPDATE trigger + trusted SECURITY DEFINER sync helper are in place.
  if has_table_privilege('anon', 'public.medicines', 'UPDATE')
     or has_table_privilege('authenticated', 'public.medicines', 'UPDATE')
     or exists (
       select 1
       from information_schema.column_privileges cp
       where cp.table_schema = 'public'
         and cp.table_name = 'medicines'
         and cp.privilege_type = 'UPDATE'
         and cp.column_name in (
           'id',
           'user_id',
           'stock_quantity',
           'batch_number',
           'expiry_date',
           'is_archived',
           'archived_at',
           'archived_reason',
           'created_at',
           'updated_at'
         )
         and cp.grantee in ('PUBLIC', 'anon', 'authenticated')
     )
     or exists (
       select 1
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname = 'medicines'
         and a.attnum > 0
         and not a.attisdropped
         and a.attname in (
           'id',
           'user_id',
           'stock_quantity',
           'batch_number',
           'expiry_date',
           'is_archived',
           'archived_at',
           'archived_reason',
           'created_at',
           'updated_at'
         )
         and (
           has_column_privilege('anon', c.oid, a.attnum, 'UPDATE')
           or has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE')
         )
     )
  then
    raise exception
      'V2.03.01 aborted: anon or authenticated must not have UPDATE privilege on protected stock, batch, expiry, or archival columns of public.medicines.';
  end if;

  if not exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'medicines'
      and t.tgname = 'trg_medicines_protect_stock_quantity'
      and not t.tgisinternal
      and t.tgenabled <> 'D'
  ) then
    raise exception
      'V2.03.01 aborted: trg_medicines_protect_stock_quantity must exist and be enabled on public.medicines.';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f'
      and n.nspname = 'private'
      and p.proname = 'sync_medicine_from_batches'
      and p.prosecdef = true
      and pg_get_userbyid(p.proowner) not in ('anon', 'authenticated')
  ) then
    raise exception
      'V2.03.01 aborted: private.sync_medicine_from_batches must be SECURITY DEFINER owned by a trusted non-client role.';
  end if;
end;
$$;

commit;

-- ============================================================================
-- READ-ONLY PRE-FLIGHT QUERIES (RUN BEFORE APPLYING — DO NOT MODIFY DATA)
-- 1. All ordinary PL/pgSQL or SQL callers of insert_stock_movement:
--    select n.nspname as schema_name,
--           p.proname as function_name,
--           p.pronargs as arg_count,
--           pg_get_function_identity_arguments(p.oid) as identity_args,
--           p.prosecdef as is_security_definer,
--           pg_get_userbyid(p.proowner) as owner_name
--    from pg_proc p
--    join pg_namespace n on n.oid = p.pronamespace
--    join pg_language l on l.oid = p.prolang
--    where p.prokind = 'f'
--      and l.lanname in ('plpgsql', 'sql')
--      and n.nspname not in ('pg_catalog', 'information_schema')
--      and pg_get_functiondef(p.oid) ilike '%insert_stock_movement%'
--    order by n.nspname, p.proname;
--
-- 2. All user triggers on public tables or calling private functions:
--    select n.nspname as table_schema,
--           c.relname as table_name,
--           t.tgname as trigger_name,
--           fn.nspname as function_schema,
--           fp.proname as function_name
--    from pg_trigger t
--    join pg_class c on c.oid = t.tgrelid
--    join pg_namespace n on n.oid = c.relnamespace
--    join pg_proc fp on fp.oid = t.tgfoid
--    join pg_namespace fn on fn.oid = fp.pronamespace
--    where not t.tgisinternal
--      and (n.nspname = 'public' or fn.nspname = 'private')
--    order by n.nspname, c.relname, t.tgname;
--
-- 3. Existing public RPC signatures & owners:
--    select n.nspname, p.proname, p.pronargs,
--           pg_get_function_identity_arguments(p.oid) as identity_args,
--           p.prosecdef as is_security_definer,
--           pg_get_userbyid(p.proowner) as owner_name
--    from pg_proc p
--    join pg_namespace n on n.oid = p.pronamespace
--    where p.prokind = 'f'
--      and n.nspname = 'public'
--      and p.proname in ('complete_sale', 'void_sale', 'adjust_medicine_stock', 'record_credit_payment')
--    order by p.proname;
--
-- POST-APPLY VERIFICATION QUERIES:
-- 1. Confirm medicines_count = batches_count (immediately post-backfill).
-- 2. Confirm 0 stock mismatches across medicines vs medicine_batches.
-- 3. Confirm authenticated has NO USAGE on private and NO EXECUTE on any private fn.
-- 4. Confirm UPDATE public.medicines SET stock_quantity = 999, batch_number = 'X',
--    or expiry_date = '2030-01-01' all fail (42501) for authenticated users, while
--    legitimate metadata edits (name, selling_price, etc.) and Restock/sales sync succeed.
-- 5. Confirm INSERT/UPDATE/DELETE on public.medicine_batches fails (42501).
-- 6. Confirm DELETE on a medicine with sales/movements fails cleanly.
-- 7. Confirm archive_medicine()/restore_medicine() and historical NULL batch_id.
-- 8. Confirm direct INSERT on public.medicines fails (42501) for authenticated users,
--    and creating a medicine via public.create_medicine_with_opening_stock() succeeds.
-- ============================================================================
