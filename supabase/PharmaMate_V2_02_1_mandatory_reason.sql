-- PharmaMate POS - V2.02.1 Mandatory Stock Adjustment Reason
-- Review carefully before applying to the live Supabase database.
-- Take a Supabase database backup before running in production.
--
-- Scope:
--   * Updates public.adjust_medicine_stock() to reject NULL, empty, or
--     whitespace-only p_reason values for all 5 adjustment movement types:
--       stock_received, manual_adjustment, damaged, expired, customer_return
--   * Keeps p_notes optional.
--   * Preserves the exact existing RPC signature, SECURITY INVOKER mode,
--     search_path, grants, FOR UPDATE locking, idempotency, sign checks,
--     and non-negative stock validation.
--   * Does NOT modify, delete, or rewrite any existing stock_movements,
--     medicines, sales, sale_items, or receipts.
--   * Does NOT touch complete_sale, void_sale, or record_credit_payment.

begin;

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
  v_clean_reason text := regexp_replace(
    coalesce(p_reason, ''),
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
  );
  v_clean_key text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_qty_before integer;
  v_qty_after integer;
  v_batch text;
  v_expiry date;
  v_ref_type text;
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

  -- Mandatory reason check for all 5 adjustment movement types
  if v_clean_reason = '' then
    raise exception 'Please provide a reason for this stock movement.';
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
    v_clean_reason,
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
-- VERIFICATION CHECKLIST (AFTER APPLYING IN STAGING/LIVE)
-- 1. adjust_medicine_stock with p_reason = '' -> rejected with exact message.
-- 2. adjust_medicine_stock with p_reason = '   ' -> rejected with exact message.
-- 3. adjust_medicine_stock with p_reason = NULL -> rejected with exact message.
-- 4. adjust_medicine_stock with valid p_reason and p_notes = '' -> succeeds.
-- 5. Confirm stock_movements row stores trimmed reason and balance matches.
-- 6. Confirm historical rows (including earlier empty-reason adjustment) are untouched.
-- ============================================================================
