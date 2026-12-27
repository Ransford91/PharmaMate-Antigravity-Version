-- PharmaMate POS - V2.01 checkout hardening
-- Apply only after taking a Supabase database backup.
-- This migration preserves the existing tables and RPC signature.
-- It intentionally aborts if historical receipt numbers are duplicated.

begin;

-- 1) Prevent duplicate receipt numbers within one pharmacy account.
-- Preflight is explicit: do not delete or rewrite existing receipts automatically.
do $$
declare
  duplicate_groups bigint;
begin
  select count(*) into duplicate_groups
  from (
    select user_id, receipt_number
    from public.sales
    group by user_id, receipt_number
    having count(*) > 1
  ) d;

  if duplicate_groups > 0 then
    raise exception
      'Migration stopped: % duplicate (user_id, receipt_number) groups exist. Resolve these deliberately, then rerun.',
      duplicate_groups;
  end if;
end;
$$;

create unique index if not exists uq_sales_user_receipt_number
  on public.sales (user_id, receipt_number);

-- 2) Harden checkout validation.
--    * Requires a JSON array with a reasonable maximum size.
--    * Validates item IDs and positive integer quantities.
--    * Locks each distinct medicine in deterministic order.
--    * Checks combined quantities when the same medicine appears more than once.
--    * Validates ownership of every supplied patient_id, including cash sales.
--    * Continues to derive prices, costs, expiry and stock from database rows.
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
  v_line_total numeric(12, 2);
  v_patient_record_name text;
  v_patient_name text := coalesce(nullif(trim(p_patient_name), ''), 'Walk-in Customer');
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_receipt_number is null or trim(p_receipt_number) = '' then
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

  -- Validate every line before doing any writes. The casts are wrapped so
  -- malformed client input produces a clear database error.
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

  -- Lock each unique medicine in stable order to reduce deadlock risk.
  -- The combined quantity check prevents duplicate cart lines from bypassing
  -- the available-stock validation.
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

  -- Validate patient ownership whenever a patient is supplied, not just for credit.
  if p_patient_id is not null then
    select name into v_patient_record_name
    from public.patients
    where id = p_patient_id
      and user_id = v_user_id;

    if not found then
      raise exception 'Selected patient not found in this pharmacy';
    end if;

    -- Keep existing credit behavior (use the saved customer's account name).
    -- For cash/MoMo/card sales, preserve an explicitly provided patient name
    -- (e.g. a saved customer buying prescription medicine for someone else).
    if v_is_credit or nullif(trim(p_patient_name), '') is null then
      v_patient_name := v_patient_record_name;
    end if;
  end if;

  -- Recalculate totals exclusively from current database medicine records.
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
    trim(p_receipt_number),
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

  -- Insert each original cart line and decrement stock. The unique medicine
  -- rows remain locked until this transaction completes.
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
    );

    update public.medicines
    set stock_quantity = stock_quantity - v_qty
    where id = v_med.id
      and user_id = v_user_id;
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

-- Keep RPC callable by authenticated users only.
revoke execute on function public.complete_sale(text, uuid, text, text, text, jsonb)
  from public, anon;
grant execute on function public.complete_sale(text, uuid, text, text, text, jsonb)
  to authenticated;

commit;

-- AFTER applying, test in a staging/test account before production checkout:
-- 1. Sell two lines for the same medicine where combined quantity is within stock.
-- 2. Attempt duplicate lines whose combined quantity exceeds stock (must fail).
-- 3. Attempt to attach another account's patient UUID (must fail).
-- 4. Attempt a blank receipt number (must fail).
-- 5. Confirm normal cash, MoMo/card and credit sales still work.
