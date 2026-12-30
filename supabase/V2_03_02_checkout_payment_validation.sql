-- ============================================================================
-- PharmaMate POS - V2.03.02 Checkout Payment Validation & Credit Integrity
-- ============================================================================
-- Dependencies: Apply AFTER schema.sql, V2.01, V2.02, V2.02.1, and V2.03.01.
--
-- SUMMARY OF CHANGES:
--   1. Adds nullable idempotency_key + partial unique index on public.sales
--      and enforces credit_paid <= total_amount at the database layer.
--   2. Creates immutable, RLS-protected public.credit_payments ledger
--      (SELECT-only for authenticated owners; written only by trusted RPCs).
--   3. Replaces public.complete_sale (6-arg) with canonical 8-arg RPC enforcing:
--      - Trusted server-side total recalculation from public.medicines prices
--      - Exact payment match for Cash, MTN MoMo, Telecel Cash, and Card
--        (rejects both underpayments and overpayments before mutating stock)
--      - Partial or full payment (0 <= amount_paid <= total) for Credit sales
--        with mandatory owned patient, atomic outstanding balance update, and
--        initial credit payment recording
--      - Transaction-scoped advisory lock + sale idempotency protection
--      - Full preservation of V2.03.01 FEFO batch allocation and stock_movements
--   4. Upgrades public.record_credit_payment to SECURITY DEFINER with strict
--      auth.uid() ownership, overpayment rejection, optional idempotency key,
--      FIFO credit sale settlement, and credit_payments ledger recording.
--   5. Verifies all invariants and privilege boundaries in a post-migration
--      DO-block before COMMIT (any failure rolls back the entire transaction).
--
-- SAFETY GUARANTEES:
--   * Preserves all existing sales, sale_items, stock_movements, batches,
--     medicines, patients, suppliers, and profiles without deleting or
--     rewriting historical records.
--   * Zero client write privileges on public.credit_payments,
--     public.medicine_batches, or public.stock_movements.
--   * Zero client USAGE or EXECUTE privileges on schema private.
-- ============================================================================

begin;

-- ============================================================================
-- 0. PRE-REQUISITE GUARD (REQUIRE V2.03.01 BATCH FOUNDATION)
-- ============================================================================
do $$
begin
  if to_regclass('public.medicine_batches') is null then
    raise exception
      'V2.03.02 aborted: public.medicine_batches does not exist. Apply PharmaMate_V2_03_01_batches.sql first.';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f'
      and n.nspname = 'private'
      and p.proname = 'insert_stock_movement'
      and p.pronargs = 15
  ) then
    raise exception
      'V2.03.02 aborted: 15-arg private.insert_stock_movement is missing. Apply PharmaMate_V2_03_01_batches.sql first.';
  end if;
end;
$$;

-- ============================================================================
-- 1. SALES IDEMPOTENCY & NON-NEGATIVE OUTSTANDING BALANCE CONSTRAINT
-- ============================================================================
alter table public.sales
  add column if not exists idempotency_key text;

create unique index if not exists uq_sales_user_idempotency
  on public.sales (user_id, idempotency_key)
  where idempotency_key is not null;

do $$
declare
  v_overpaid_sales bigint;
begin
  select count(*) into v_overpaid_sales
  from public.sales
  where credit_paid > total_amount;

  if v_overpaid_sales > 0 then
    raise exception
      'V2.03.02 aborted: % existing sale(s) have credit_paid > total_amount. Reconcile before applying.',
      v_overpaid_sales;
  end if;

  if not exists (
    select 1
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'sales'
      and con.conname = 'chk_sales_credit_paid_lte_total'
  ) then
    alter table public.sales
      add constraint chk_sales_credit_paid_lte_total
      check (credit_paid <= total_amount);
  end if;
end;
$$;

-- ============================================================================
-- 2. IMMUTABLE CREDIT PAYMENTS LEDGER (SELECT-ONLY RLS FOR OWNERS)
-- ============================================================================
create table if not exists public.credit_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  sale_id uuid references public.sales(id) on delete set null,
  amount numeric(12, 2) not null check (amount > 0),
  payment_type text not null check (
    payment_type in ('initial_credit_payment', 'credit_repayment')
  ),
  notes text not null default '',
  idempotency_key text,
  created_at timestamptz not null default now()
);

create index if not exists idx_credit_payments_user_created
  on public.credit_payments (user_id, created_at desc);

create index if not exists idx_credit_payments_patient_id
  on public.credit_payments (patient_id, created_at desc);

create index if not exists idx_credit_payments_sale_id
  on public.credit_payments (sale_id)
  where sale_id is not null;

create unique index if not exists uq_credit_payments_user_idempotency
  on public.credit_payments (user_id, idempotency_key)
  where idempotency_key is not null;

revoke all on table public.credit_payments from public, anon, authenticated;
grant select on table public.credit_payments to authenticated;

alter table public.credit_payments enable row level security;

drop policy if exists "credit_payments_select_own" on public.credit_payments;
create policy "credit_payments_select_own" on public.credit_payments
  for select to authenticated
  using ((select auth.uid()) = user_id);

create or replace function private.enforce_credit_payments_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    -- Allow cascade deletion only when the owning auth.users account is deleted.
    if not exists (select 1 from auth.users where id = old.user_id) then
      return old;
    end if;
    raise exception 'Credit payment records are immutable and cannot be deleted.';
  end if;

  if tg_op = 'UPDATE' then
    -- Allow only FK ON DELETE SET NULL on sale_id if a sale is removed.
    if old.sale_id is not null
       and new.sale_id is null
       and old.id is not distinct from new.id
       and old.user_id is not distinct from new.user_id
       and old.patient_id is not distinct from new.patient_id
       and old.amount is not distinct from new.amount
       and old.payment_type is not distinct from new.payment_type
       and old.notes is not distinct from new.notes
       and old.idempotency_key is not distinct from new.idempotency_key
       and old.created_at is not distinct from new.created_at
       and not exists (select 1 from public.sales where id = old.sale_id)
    then
      return new;
    end if;
    raise exception 'Credit payment records are immutable and cannot be edited.';
  end if;

  return new;
end;
$$;

revoke execute on function private.enforce_credit_payments_immutable()
  from public, anon, authenticated;

drop trigger if exists trg_credit_payments_immutable on public.credit_payments;
create trigger trg_credit_payments_immutable
  before update or delete on public.credit_payments
  for each row execute function private.enforce_credit_payments_immutable();

-- ============================================================================
-- 3. REPLACE public.complete_sale WITH PAYMENT-VALIDATED 8-ARG RPC
-- Drop old 6-arg signature inside this transaction so PostgREST has zero
-- overload ambiguity and unvalidated 6-arg calls cannot bypass payment checks.
-- ============================================================================
drop function if exists public.complete_sale(text, uuid, text, text, text, jsonb);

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

    -- Serialize concurrent retries for the same pharmacy + checkout key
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

  -- Deterministically lock medicines & batches, validate stock/expiry,
  -- and compute trusted server-side payable total BEFORE any writes.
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

    v_expected_total := round(
      v_expected_total + round(v_med.selling_price * v_required_qty, 2),
      2
    );
  end loop;

  -- Server-side payment validation against trusted DB total (before any mutations)
  if v_is_credit then
    if v_amount_paid > v_expected_total then
      raise exception 'Amount paid (GH₵ %) cannot exceed the sale total (GH₵ %).',
        to_char(v_amount_paid, 'FM999999990.00'),
        to_char(v_expected_total, 'FM999999990.00');
    end if;
    v_credit_paid := v_amount_paid;
    v_outstanding := round(v_expected_total - v_amount_paid, 2);
  else
    if v_amount_paid < v_expected_total then
      raise exception 'Underpayment rejected: % payment is short by GH₵ %. Exact amount required: GH₵ %.',
        p_payment_method,
        to_char(v_expected_total - v_amount_paid, 'FM999999990.00'),
        to_char(v_expected_total, 'FM999999990.00');
    end if;
    if v_amount_paid > v_expected_total then
      raise exception 'Overpayment rejected: % payment exceeds total by GH₵ %. Exact amount required: GH₵ %.',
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

  -- FEFO batch allocation & stock movement audit logging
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
      v_total := round(v_total + v_line_total, 2);
      v_profit := round(v_profit + round((v_med.selling_price - v_batch.unit_cost) * v_take, 2), 2);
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
-- 4. UPGRADE public.record_credit_payment (OVERPAYMENT GUARD + IDEMPOTENCY)
-- Drop 2-arg signature and replace with 3-arg signature (3rd arg defaults NULL)
-- so both 2-arg and 3-arg PostgREST calls work cleanly with zero ambiguity.
-- ============================================================================
drop function if exists public.record_credit_payment(uuid, numeric);

create or replace function public.record_credit_payment(
  p_patient_id uuid,
  p_amount numeric,
  p_idempotency_key text default null
)
returns numeric
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_patient public.patients%rowtype;
  v_existing_payment public.credit_payments%rowtype;
  v_amount numeric(12, 2);
  v_remaining numeric(12, 2);
  v_new_balance numeric(12, 2);
  v_sale record;
  v_sale_due numeric(12, 2);
  v_pay_here numeric(12, 2);
  v_clean_key text := nullif(
    regexp_replace(coalesce(p_idempotency_key, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    ''
  );
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;

  if p_amount is null or p_amount = 'NaN'::numeric or p_amount <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;

  if round(p_amount, 2) <> p_amount then
    raise exception 'Payment amount cannot have more than 2 decimal places';
  end if;

  v_amount := round(p_amount, 2);

  if v_clean_key is not null then
    if length(v_clean_key) > 128 then
      raise exception 'Idempotency key must not exceed 128 characters';
    end if;

    perform pg_advisory_xact_lock(
      hashtext('pharmamate:credit_payment:' || v_user_id::text || ':' || v_clean_key)
    );
  end if;

  select * into v_patient
  from public.patients
  where id = p_patient_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Patient not found';
  end if;

  if v_clean_key is not null then
    select * into v_existing_payment
    from public.credit_payments
    where user_id = v_user_id
      and idempotency_key = v_clean_key;

    if found then
      if v_existing_payment.patient_id <> p_patient_id
         or v_existing_payment.amount <> v_amount
      then
        raise exception 'Idempotency key conflict: this payment key was already used for a different repayment.';
      end if;
      return v_patient.amount_owed;
    end if;
  end if;

  if v_patient.amount_owed <= 0 then
    raise exception 'This customer has no outstanding credit balance.';
  end if;

  if v_amount > v_patient.amount_owed then
    raise exception 'Payment amount (GH₵ %) exceeds customer outstanding balance (GH₵ %).',
      to_char(v_amount, 'FM999999990.00'),
      to_char(v_patient.amount_owed, 'FM999999990.00');
  end if;

  v_remaining := v_amount;

  for v_sale in
    select id, total_amount, credit_paid
    from public.sales
    where user_id = v_user_id
      and patient_id = p_patient_id
      and is_credit = true
      and status = 'completed'
      and credit_paid < total_amount
    order by created_at asc, id asc
    for update
  loop
    exit when v_remaining <= 0;
    v_sale_due := round(v_sale.total_amount - v_sale.credit_paid, 2);
    v_pay_here := least(v_remaining, v_sale_due);

    update public.sales
    set credit_paid = round(credit_paid + v_pay_here, 2)
    where id = v_sale.id and user_id = v_user_id;

    v_remaining := round(v_remaining - v_pay_here, 2);
  end loop;

  v_new_balance := greatest(0, round(v_patient.amount_owed - v_amount, 2));

  update public.patients
  set amount_owed = v_new_balance
  where id = p_patient_id and user_id = v_user_id;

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
    null,
    v_amount,
    'credit_repayment',
    'Credit repayment recorded',
    v_clean_key
  );

  return v_new_balance;
end;
$$;

revoke execute on function public.record_credit_payment(uuid, numeric, text)
  from public, anon;
grant execute on function public.record_credit_payment(uuid, numeric, text)
  to authenticated;

-- ============================================================================
-- 5. POST-MIGRATION SECURITY & INTEGRITY GUARDS (ABORTS TX ON ANY ANOMALY)
-- ============================================================================
do $$
declare
  v_complete_count bigint;
  v_complete_args integer;
  v_repay_count bigint;
  v_repay_args integer;
  v_leaked_private bigint;
  v_invalid_sales bigint;
  v_negative_owed bigint;
begin
  -- A) Exactly 1 public.complete_sale (8 args, SECURITY DEFINER, authenticated-only)
  select count(*), coalesce(max(p.pronargs), 0)
    into v_complete_count, v_complete_args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f'
    and n.nspname = 'public'
    and p.proname = 'complete_sale';

  if v_complete_count <> 1 or v_complete_args <> 8 then
    raise exception
      'V2.03.02 aborted: expected 1 public.complete_sale with 8 args (found %, args=%).',
      v_complete_count, v_complete_args;
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname = 'public' and p.proname = 'complete_sale'
      and (not p.prosecdef
           or has_function_privilege('anon', p.oid, 'EXECUTE')
           or not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  ) then
    raise exception 'V2.03.02 aborted: public.complete_sale security/privilege guard failed.';
  end if;

  -- B) Exactly 1 public.record_credit_payment (3 args, SECURITY DEFINER, authenticated-only)
  select count(*), coalesce(max(p.pronargs), 0)
    into v_repay_count, v_repay_args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f'
    and n.nspname = 'public'
    and p.proname = 'record_credit_payment';

  if v_repay_count <> 1 or v_repay_args <> 3 then
    raise exception
      'V2.03.02 aborted: expected 1 public.record_credit_payment with 3 args (found %, args=%).',
      v_repay_count, v_repay_args;
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname = 'public' and p.proname = 'record_credit_payment'
      and (not p.prosecdef
           or has_function_privilege('anon', p.oid, 'EXECUTE')
           or not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  ) then
    raise exception 'V2.03.02 aborted: public.record_credit_payment security/privilege guard failed.';
  end if;

  -- C) public.credit_payments is RLS-enabled and SELECT-only for authenticated
  if has_table_privilege('anon', 'public.credit_payments', 'SELECT')
     or has_table_privilege('anon', 'public.credit_payments', 'INSERT')
     or has_table_privilege('authenticated', 'public.credit_payments', 'INSERT')
     or has_table_privilege('authenticated', 'public.credit_payments', 'UPDATE')
     or has_table_privilege('authenticated', 'public.credit_payments', 'DELETE')
     or not has_table_privilege('authenticated', 'public.credit_payments', 'SELECT')
  then
    raise exception 'V2.03.02 aborted: public.credit_payments privilege guard failed.';
  end if;

  if not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'credit_payments' and c.relrowsecurity
  ) then
    raise exception 'V2.03.02 aborted: RLS must be enabled on public.credit_payments.';
  end if;

  -- D) Zero leaked privileges on schema private or any private function
  if has_schema_privilege('anon', 'private', 'USAGE')
     or has_schema_privilege('authenticated', 'private', 'USAGE')
  then
    raise exception 'V2.03.02 aborted: client roles must not have USAGE on schema private.';
  end if;

  select count(*) into v_leaked_private
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.prokind = 'f'
    and n.nspname = 'private'
    and (has_function_privilege('anon', p.oid, 'EXECUTE')
         or has_function_privilege('authenticated', p.oid, 'EXECUTE'));

  if v_leaked_private > 0 then
    raise exception 'V2.03.02 aborted: % private function(s) leaked EXECUTE to client roles.', v_leaked_private;
  end if;

  -- E) Non-negative credit integrity invariants
  select count(*) into v_invalid_sales from public.sales where credit_paid > total_amount;
  select count(*) into v_negative_owed from public.patients where amount_owed < 0;

  if v_invalid_sales > 0 or v_negative_owed > 0 then
    raise exception 'V2.03.02 aborted: credit integrity invariant violated (overpaid_sales=%, negative_owed=%).',
      v_invalid_sales, v_negative_owed;
  end if;
end;
$$;

commit;
