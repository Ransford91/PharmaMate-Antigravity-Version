-- PharmaMate POS — Supabase Database Schema (V1)
-- Run this script in your Supabase project's SQL Editor.

create extension if not exists "pgcrypto";

-- ============================================================================
-- 1. PROFILES (Pharmacy Settings linked to Supabase Auth user)
-- ============================================================================
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  pharmacy_name text not null default 'PharmaMate Chemical Shop',
  pharmacist_name text not null default '',
  license_number text not null default '',
  phone text not null default '',
  location text not null default 'Accra, Ghana',
  currency text not null default 'GH¢',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Automatically create a pharmacy profile when a user signs up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (
    id,
    pharmacy_name,
    pharmacist_name,
    phone,
    location,
    license_number,
    currency
  )
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'pharmacy_name', ''), 'My Pharmacy'),
    coalesce(nullif(new.raw_user_meta_data->>'pharmacist_name', ''), ''),
    coalesce(nullif(new.raw_user_meta_data->>'phone', ''), ''),
    coalesce(nullif(new.raw_user_meta_data->>'location', ''), 'Accra, Ghana'),
    coalesce(nullif(new.raw_user_meta_data->>'license_number', ''), ''),
    'GH¢'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- 2. SUPPLIERS
-- ============================================================================
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  phone text not null,
  location text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_suppliers_user_id on public.suppliers(user_id);

-- ============================================================================
-- 3. MEDICINES
-- Required columns: batch_number, expiry_date, generic_name, requires_prescription
-- ============================================================================
create table if not exists public.medicines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  generic_name text not null,
  brand text not null default '',
  category text not null check (
    category in (
      'Tablets',
      'Syrup',
      'Injection',
      'Cream',
      'Antibiotic',
      'Painkiller',
      'Vitamins',
      'First Aid'
    )
  ),
  strength text not null default '',
  selling_price numeric(12, 2) not null check (selling_price >= 0),
  cost_price numeric(12, 2) not null default 0 check (cost_price >= 0),
  stock_quantity integer not null default 0 check (stock_quantity >= 0),
  batch_number text not null,
  expiry_date date not null,
  supplier_id uuid references public.suppliers(id) on delete set null,
  supplier_name text not null default '',
  requires_prescription boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_medicines_user_id on public.medicines(user_id);
create index if not exists idx_medicines_supplier_id on public.medicines(supplier_id);
create index if not exists idx_medicines_expiry_date on public.medicines(expiry_date);
create index if not exists idx_medicines_category on public.medicines(category);

-- ============================================================================
-- 4. PATIENTS / CUSTOMERS
-- ============================================================================
create table if not exists public.patients (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  phone text not null default '',
  amount_owed numeric(12, 2) not null default 0 check (amount_owed >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_patients_user_id on public.patients(user_id);

-- ============================================================================
-- 5. SALES
-- ============================================================================
create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  receipt_number text not null,
  patient_id uuid references public.patients(id) on delete set null,
  patient_name text not null default 'Walk-in Customer',
  doctor_name text not null default '',
  payment_method text not null check (
    payment_method in ('Cash', 'MTN MoMo', 'Telecel Cash', 'Card', 'Credit')
  ),
  is_credit boolean not null default false,
  credit_paid numeric(12, 2) not null default 0 check (credit_paid >= 0),
  total_amount numeric(12, 2) not null check (total_amount >= 0),
  total_profit numeric(12, 2) not null default 0,
  items_count integer not null default 0,
  status text not null default 'completed'
    check (status in ('completed', 'voided')),
  void_reason text not null default '',
  voided_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_sales_user_id on public.sales(user_id);
create index if not exists idx_sales_created_at on public.sales(created_at desc);
create index if not exists idx_sales_patient_id on public.sales(patient_id);
create index if not exists idx_sales_status on public.sales(status);

-- ============================================================================
-- 6. SALE ITEMS
-- ============================================================================
create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete cascade,
  medicine_id uuid references public.medicines(id) on delete set null,
  medicine_name text not null,
  generic_name text not null default '',
  strength text not null default '',
  batch_number text not null,
  expiry_date date not null,
  dosage_instruction text not null default '',
  quantity integer not null check (quantity > 0),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  unit_cost numeric(12, 2) not null default 0 check (unit_cost >= 0),
  line_total numeric(12, 2) not null check (line_total >= 0),
  requires_prescription boolean not null default false
);

create index if not exists idx_sale_items_user_id on public.sale_items(user_id);
create index if not exists idx_sale_items_sale_id on public.sale_items(sale_id);
create index if not exists idx_sale_items_medicine_id on public.sale_items(medicine_id);

-- ============================================================================
-- LEAST-PRIVILEGE GRANTS & ROW LEVEL SECURITY (RLS)
-- Each authenticated pharmacy account can only read and write its own records.
-- ============================================================================
revoke all on table public.profiles, public.suppliers, public.medicines, public.patients, public.sales, public.sale_items from anon;
revoke all on table public.profiles, public.suppliers, public.medicines, public.patients, public.sales, public.sale_items from authenticated;

grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.suppliers to authenticated;
grant select, insert, update, delete on table public.medicines to authenticated;
grant select, insert, update, delete on table public.patients to authenticated;
grant select, insert, update, delete on table public.sales to authenticated;
grant select, insert, update, delete on table public.sale_items to authenticated;

alter table public.profiles enable row level security;
alter table public.suppliers enable row level security;
alter table public.medicines enable row level security;
alter table public.patients enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);
drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated
  with check ((select auth.uid()) = id);
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "suppliers_all_own" on public.suppliers;
create policy "suppliers_all_own" on public.suppliers
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "medicines_all_own" on public.medicines;
create policy "medicines_all_own" on public.medicines
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "patients_all_own" on public.patients;
create policy "patients_all_own" on public.patients
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "sales_all_own" on public.sales;
create policy "sales_all_own" on public.sales
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "sale_items_all_own" on public.sale_items;
create policy "sale_items_all_own" on public.sale_items
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Lock down SECURITY DEFINER signup trigger function from direct RPC execution
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- ============================================================================
-- UPDATED_AT TRIGGER FOR PROFILES & MEDICINES
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_medicines_updated_at on public.medicines;
create trigger trg_medicines_updated_at
  before update on public.medicines
  for each row execute function public.set_updated_at();

-- ============================================================================
-- ATOMIC RPC: complete_sale
-- Validates expiry dates and stock server-side, creates sale + sale_items,
-- deducts inventory, and updates patient credit balance if Credit sale.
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
set search_path = public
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
  v_qty integer;
  v_line_total numeric(12, 2);
  v_patient_name text := coalesce(nullif(trim(p_patient_name), ''), 'Walk-in Customer');
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_payment_method not in ('Cash', 'MTN MoMo', 'Telecel Cash', 'Card', 'Credit') then
    raise exception 'Invalid payment method';
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty';
  end if;

  if v_is_credit and p_patient_id is null then
    raise exception 'Please select a patient for credit sales';
  end if;

  -- First pass: validate stock, expiry, and prescription requirements with row locks
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_qty := (v_item->>'quantity')::integer;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Invalid quantity in cart';
    end if;

    select * into v_med
    from public.medicines
    where id = (v_item->>'medicine_id')::uuid
      and user_id = v_user_id
    for update;

    if not found then
      raise exception 'Medicine not found';
    end if;

    if v_med.expiry_date < current_date then
      raise exception 'Expired! Cannot sell %', v_med.name;
    end if;

    if v_med.stock_quantity < v_qty then
      raise exception 'Not enough stock for % (available: %)', v_med.name, v_med.stock_quantity;
    end if;

    if v_med.requires_prescription then
      v_has_rx := true;
    end if;

    v_line_total := round(v_med.selling_price * v_qty, 2);
    v_total := v_total + v_line_total;
    v_profit := v_profit + round((v_med.selling_price - v_med.cost_price) * v_qty, 2);
    v_items_count := v_items_count + v_qty;
  end loop;

  if v_has_rx then
    if nullif(trim(p_patient_name), '') is null or nullif(trim(p_doctor_name), '') is null then
      raise exception 'Prescription medicine requires Patient Name and Doctor Name';
    end if;
  end if;

  if v_is_credit then
    select name into v_patient_name
    from public.patients
    where id = p_patient_id and user_id = v_user_id;
    if not found then
      raise exception 'Selected patient not found';
    end if;
  end if;

  insert into public.sales (
    user_id,
    receipt_number,
    patient_id,
    patient_name,
    doctor_name,
    payment_method,
    is_credit,
    credit_paid,
    total_amount,
    total_profit,
    items_count
  )
  values (
    v_user_id,
    p_receipt_number,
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

  -- Second pass: insert sale items and deduct medicine stock
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_qty := (v_item->>'quantity')::integer;

    select * into v_med
    from public.medicines
    where id = (v_item->>'medicine_id')::uuid
      and user_id = v_user_id;

    v_line_total := round(v_med.selling_price * v_qty, 2);

    insert into public.sale_items (
      user_id,
      sale_id,
      medicine_id,
      medicine_name,
      generic_name,
      strength,
      batch_number,
      expiry_date,
      dosage_instruction,
      quantity,
      unit_price,
      unit_cost,
      line_total,
      requires_prescription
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
    where id = v_med.id and user_id = v_user_id;
  end loop;

  if v_is_credit then
    update public.patients
    set amount_owed = amount_owed + v_total
    where id = p_patient_id and user_id = v_user_id;
  end if;

  return v_sale_id;
end;
$$;

-- ============================================================================
-- ATOMIC RPC: record_credit_payment
-- Reduces patient's balance and marks unpaid credit sales paid oldest-first.
-- ============================================================================
create or replace function public.record_credit_payment(
  p_patient_id uuid,
  p_amount numeric
)
returns numeric
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_patient public.patients%rowtype;
  v_apply numeric(12, 2);
  v_remaining numeric(12, 2);
  v_sale record;
  v_sale_due numeric(12, 2);
  v_pay_here numeric(12, 2);
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;

  select * into v_patient
  from public.patients
  where id = p_patient_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Patient not found';
  end if;

  v_apply := least(round(p_amount, 2), v_patient.amount_owed);
  v_remaining := v_apply;

  for v_sale in
    select id, total_amount, credit_paid
    from public.sales
    where user_id = v_user_id
      and patient_id = p_patient_id
      and is_credit = true
      and status = 'completed'
      and credit_paid < total_amount
    order by created_at asc
    for update
  loop
    exit when v_remaining <= 0;
    v_sale_due := v_sale.total_amount - v_sale.credit_paid;
    v_pay_here := least(v_remaining, v_sale_due);

    update public.sales
    set credit_paid = credit_paid + v_pay_here
    where id = v_sale.id and user_id = v_user_id;

    v_remaining := v_remaining - v_pay_here;
  end loop;

  update public.patients
  set amount_owed = greatest(0, amount_owed - v_apply)
  where id = p_patient_id and user_id = v_user_id;

  return greatest(0, v_patient.amount_owed - v_apply);
end;
$$;

-- ============================================================================
-- ATOMIC RPC: void_sale
-- Cancels a completed sale, restores stock to medicines, and reverses unpaid credit.
-- ============================================================================
create or replace function public.void_sale(
  p_sale_id uuid,
  p_reason text default ''
)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_sale public.sales%rowtype;
  v_item record;
  v_unpaid numeric(12, 2);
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

  for v_item in
    select medicine_id, quantity
    from public.sale_items
    where sale_id = p_sale_id and user_id = v_user_id
  loop
    if v_item.medicine_id is not null then
      update public.medicines
      set stock_quantity = stock_quantity + v_item.quantity
      where id = v_item.medicine_id and user_id = v_user_id;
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
    void_reason = coalesce(nullif(trim(p_reason), ''), 'Canceled by pharmacist'),
    voided_at = v_voided_at
  where id = p_sale_id and user_id = v_user_id;

  return v_voided_at;
end;
$$;

-- Restrict RPC execution to signed-in pharmacy accounts only
revoke execute on function public.complete_sale(text, uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.complete_sale(text, uuid, text, text, text, jsonb) to authenticated;

revoke execute on function public.record_credit_payment(uuid, numeric) from public, anon;
grant execute on function public.record_credit_payment(uuid, numeric) to authenticated;

revoke execute on function public.void_sale(uuid, text) from public, anon;
grant execute on function public.void_sale(uuid, text) to authenticated;
