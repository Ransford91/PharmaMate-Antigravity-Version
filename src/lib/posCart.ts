import type { CartItem, Medicine } from '../types';

export function getCartKey(item: Pick<CartItem, 'medicine' | 'sell_unit'>): string {
  return `${item.medicine.id}::${item.sell_unit ?? 'unit'}`;
}

export function getTabletsUsedForMedicine(
  cartItems: CartItem[],
  medicineId: string
): number {
  return cartItems.reduce((sum, item) => {
    if (item.medicine.id !== medicineId) return sum;
    return sum + item.quantity * (item.tablets_per_unit ?? 1);
  }, 0);
}

/**
 * Derive total quantity currently in the cart per medicine ID.
 * Returns a fresh Map directly from cart state so browsing cards stay in sync.
 */
export function getCartQuantityByMedicineId(
  cartItems: CartItem[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of cartItems) {
    counts.set(
      item.medicine.id,
      (counts.get(item.medicine.id) ?? 0) + item.quantity
    );
  }
  return counts;
}

export interface CartMutationResult {
  nextCart: CartItem[];
  error: string | null;
}

/**
 * Add a standard (non-break-bulk) medicine to cart, incrementing the existing
 * cart line instead of creating duplicate entries, while respecting stock limits.
 */
export function addStandardMedicineToCart(
  cartItems: CartItem[],
  medicine: Medicine
): CartMutationResult {
  if (medicine.stock_quantity <= 0) {
    return {
      nextCart: cartItems,
      error: `${medicine.name} is out of stock.`,
    };
  }

  const existing = cartItems.find(
    (item) => item.medicine.id === medicine.id && !item.sell_unit
  );

  if (existing) {
    if (existing.quantity >= medicine.stock_quantity) {
      return {
        nextCart: cartItems,
        error: `Only ${medicine.stock_quantity} left in stock for ${medicine.name}.`,
      };
    }
    const existingKey = getCartKey(existing);
    return {
      nextCart: cartItems.map((item) =>
        getCartKey(item) === existingKey
          ? { ...item, quantity: item.quantity + 1 }
          : item
      ),
      error: null,
    };
  }

  return {
    nextCart: [
      ...cartItems,
      { medicine, quantity: 1, dosage_instruction: '' },
    ],
    error: null,
  };
}

/**
 * Adjust quantity of a cart line by delta (+1 / -1), removing the entry
 * automatically when quantity reaches 0 and enforcing stock availability.
 */
export function updateCartQuantityByKey(
  cartItems: CartItem[],
  cartKey: string,
  delta: number
): CartMutationResult {
  const target = cartItems.find((item) => getCartKey(item) === cartKey);
  if (!target) {
    return { nextCart: cartItems, error: null };
  }

  const nextQty = target.quantity + delta;
  if (nextQty > target.quantity) {
    const tabletsPerUnit = target.tablets_per_unit ?? 1;
    const usedOther = getTabletsUsedForMedicine(
      cartItems.filter((item) => getCartKey(item) !== cartKey),
      target.medicine.id
    );
    if (usedOther + nextQty * tabletsPerUnit > target.medicine.stock_quantity) {
      const left =
        target.medicine.stock_quantity -
        usedOther -
        target.quantity * tabletsPerUnit;
      return {
        nextCart: cartItems,
        error: `Not enough stock for ${target.medicine.name} (${Math.max(0, left)} left).`,
      };
    }
  }

  return {
    nextCart: cartItems
      .map((item) =>
        getCartKey(item) === cartKey ? { ...item, quantity: nextQty } : item
      )
      .filter((item) => item.quantity > 0),
    error: null,
  };
}

export function removeCartItemByKey(
  cartItems: CartItem[],
  cartKey: string
): CartItem[] {
  return cartItems.filter((item) => getCartKey(item) !== cartKey);
}
