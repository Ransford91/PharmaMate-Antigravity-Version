import { formatGHS } from './format';
import type { PaymentMethod } from '../types';

export interface CheckoutPaymentValidationInput {
  totalPayable: number;
  paymentMethod: PaymentMethod;
  amountPaid: string | number;
  hasCustomer?: boolean;
}

export interface CheckoutPaymentValidationResult {
  valid: boolean;
  errorMessage: string;
  normalizedTotal: number;
  normalizedAmountPaid: number | null;
  outstandingBalance: number;
  difference: number | null;
}

export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Parses a payment input string/number into a non-negative 2-decimal currency value.
 * Returns null if blank, NaN, infinite, negative, or has > 2 decimal places.
 */
export function parsePaymentAmount(raw: string | number): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const rounded = roundCurrency(raw);
    if (Math.abs(raw - rounded) > 1e-9) return null;
    return rounded;
  }

  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return roundCurrency(num);
}

/**
 * Validates checkout payment rules consistently across POS UI and store.ts:
 * - Normal methods (Cash, MTN MoMo, Telecel Cash, Card): amount paid must EXACTLY equal total payable.
 * - Credit: requires customer (when checked), allows 0 <= amountPaid <= totalPayable,
 *   computes Outstanding Balance = Total Payable - Amount Paid (>= 0).
 */
export function validateCheckoutPayment(
  input: CheckoutPaymentValidationInput
): CheckoutPaymentValidationResult {
  const normalizedTotal = roundCurrency(Math.max(0, input.totalPayable));
  const isCredit = input.paymentMethod === 'Credit';

  if (typeof input.amountPaid === 'number' && input.amountPaid < 0) {
    return {
      valid: false,
      errorMessage: 'Amount paid cannot be negative.',
      normalizedTotal,
      normalizedAmountPaid: null,
      outstandingBalance: isCredit ? normalizedTotal : 0,
      difference: null,
    };
  }

  if (typeof input.amountPaid === 'string' && input.amountPaid.trim().startsWith('-')) {
    return {
      valid: false,
      errorMessage: 'Amount paid cannot be negative.',
      normalizedTotal,
      normalizedAmountPaid: null,
      outstandingBalance: isCredit ? normalizedTotal : 0,
      difference: null,
    };
  }

  const parsedPaid = parsePaymentAmount(input.amountPaid);

  if (parsedPaid === null) {
    return {
      valid: false,
      errorMessage: isCredit
        ? 'Enter a valid initial payment amount (0.00 or more, up to 2 decimal places).'
        : `Enter the exact ${input.paymentMethod} amount received (${formatGHS(normalizedTotal)}).`,
      normalizedTotal,
      normalizedAmountPaid: null,
      outstandingBalance: isCredit ? normalizedTotal : 0,
      difference: null,
    };
  }

  const difference = roundCurrency(parsedPaid - normalizedTotal);

  if (isCredit) {
    if (input.hasCustomer === false) {
      return {
        valid: false,
        errorMessage: 'Please select or add a customer for a credit sale.',
        normalizedTotal,
        normalizedAmountPaid: parsedPaid,
        outstandingBalance: Math.max(0, roundCurrency(normalizedTotal - parsedPaid)),
        difference,
      };
    }

    if (parsedPaid > normalizedTotal) {
      return {
        valid: false,
        errorMessage: `Amount paid (${formatGHS(parsedPaid)}) cannot exceed the total payable (${formatGHS(normalizedTotal)}).`,
        normalizedTotal,
        normalizedAmountPaid: parsedPaid,
        outstandingBalance: 0,
        difference,
      };
    }

    const outstandingBalance = Math.max(
      0,
      roundCurrency(normalizedTotal - parsedPaid)
    );

    return {
      valid: true,
      errorMessage: '',
      normalizedTotal,
      normalizedAmountPaid: parsedPaid,
      outstandingBalance,
      difference,
    };
  }

  // Normal payment methods: exact match required (reject underpayments & overpayments)
  if (parsedPaid < normalizedTotal) {
    const shortBy = roundCurrency(normalizedTotal - parsedPaid);
    return {
      valid: false,
      errorMessage: `Underpayment: ${input.paymentMethod} payment is short by ${formatGHS(shortBy)}. Exact amount required: ${formatGHS(normalizedTotal)}.`,
      normalizedTotal,
      normalizedAmountPaid: parsedPaid,
      outstandingBalance: 0,
      difference,
    };
  }

  if (parsedPaid > normalizedTotal) {
    const overBy = roundCurrency(parsedPaid - normalizedTotal);
    return {
      valid: false,
      errorMessage: `Overpayment: ${input.paymentMethod} payment exceeds total by ${formatGHS(overBy)}. Exact amount required: ${formatGHS(normalizedTotal)}.`,
      normalizedTotal,
      normalizedAmountPaid: parsedPaid,
      outstandingBalance: 0,
      difference,
    };
  }

  return {
    valid: true,
    errorMessage: '',
    normalizedTotal,
    normalizedAmountPaid: parsedPaid,
    outstandingBalance: 0,
    difference: 0,
  };
}
