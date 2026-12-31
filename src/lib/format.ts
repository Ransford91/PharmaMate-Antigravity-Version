import { formatSaleUnitWord, roundMoney } from './breakBulk';
import type { ExpiryStatus, Medicine, PharmacyProfile, Sale, Supplier } from '../types';

export const LOW_STOCK_THRESHOLD = 5;
export const EXPIRING_SOON_DAYS = 30;

export function formatGHS(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `GH¢ ${safe.toLocaleString('en-GH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function getDaysUntilExpiry(expiryDate: string): number {
  const today = parseLocalDate(getTodayDateString());
  const expiry = parseLocalDate(expiryDate);
  const diffMs = expiry.getTime() - today.getTime();
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

export function getExpiryStatus(expiryDate: string): ExpiryStatus {
  const days = getDaysUntilExpiry(expiryDate);
  if (days < 0) return 'expired';
  if (days <= EXPIRING_SOON_DAYS) return 'expiring';
  return 'ok';
}

export function isLowStock(quantity: number): boolean {
  return quantity < LOW_STOCK_THRESHOLD;
}

export function formatDate(dateStr: string): string {
  if (!dateStr) return '-';
  const date = dateStr.includes('T') ? new Date(dateStr) : parseLocalDate(dateStr);
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(isoStr: string): string {
  if (!isoStr) return '-';
  const date = new Date(isoStr);
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function isSameLocalDay(isoStr: string, refDate: Date = new Date()): boolean {
  const d = new Date(isoStr);
  return (
    d.getFullYear() === refDate.getFullYear() &&
    d.getMonth() === refDate.getMonth() &&
    d.getDate() === refDate.getDate()
  );
}

export function getStartOfWeek(refDate: Date = new Date()): Date {
  const d = new Date(refDate);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? 6 : day - 1; // Monday start
  d.setDate(d.getDate() - diff);
  return d;
}

export function getStartOfMonth(refDate: Date = new Date()): Date {
  return new Date(refDate.getFullYear(), refDate.getMonth(), 1, 0, 0, 0, 0);
}

export function formatGhanaPhoneForWhatsApp(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('233')) return digits;
  if (digits.startsWith('0') && digits.length >= 10) {
    return `233${digits.slice(1)}`;
  }
  return digits;
}

export function buildWhatsAppUrl(message: string, phone?: string): string {
  const cleaned = phone ? formatGhanaPhoneForWhatsApp(phone) : '';
  const encoded = encodeURIComponent(message);
  return cleaned ? `https://wa.me/${cleaned}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function buildReceiptWhatsAppText(sale: Sale, profile: PharmacyProfile): string {
  const isVoided = sale.status === 'voided';
  const lines: string[] = [
    `*${profile.pharmacy_name}*`,
    isVoided ? '*STATUS: CANCELED / VOID*' : '',
    isVoided && sale.void_reason ? `Reason: ${sale.void_reason}` : '',
    profile.location ? `${profile.location}` : '',
    profile.license_number ? `License No.: ${profile.license_number}` : '',
    profile.phone ? `Tel: ${profile.phone}` : '',
    `----------------------------`,
    `Receipt: ${sale.receipt_number}`,
    `Date: ${formatDateTime(sale.created_at)}`,
    `Patient: ${sale.patient_name}`,
    sale.doctor_name ? `Doctor: ${sale.doctor_name}` : '',
    `Payment: ${sale.payment_method}${sale.is_credit ? ' (Credit)' : ''}`,
    `----------------------------`,
    `*Medicines:*`,
  ].filter(Boolean);

  sale.items.forEach((item, idx) => {
    const title = item.strength
      ? `${item.medicine_name} (${item.strength})`
      : item.medicine_name;
    const unitQtyLabel =
      item.unit_type && item.unit_type !== 'item'
        ? `${item.quantity} ${formatSaleUnitWord(item.unit_type, item.quantity)}`
        : String(item.quantity);
    const isSplitUnitPortion =
      Boolean(item.unit_type && item.unit_type !== 'item') &&
      roundMoney(item.quantity * item.unit_price) !== roundMoney(item.line_total);
    const deductedNote =
      (item.unit_type === 'strip' || item.unit_type === 'pack') &&
      typeof item.units_deducted === 'number' &&
      item.units_deducted > 0
        ? ` (${item.units_deducted} ${item.units_deducted === 1 ? 'tablet' : 'tablets'})`
        : '';
    lines.push(`${idx + 1}. ${title}`);
    if (isSplitUnitPortion) {
      lines.push(`   Qty: ${unitQtyLabel} (split batch portion) = ${formatGHS(item.line_total)}`);
    } else {
      lines.push(
        `   Qty: ${unitQtyLabel} x ${formatGHS(item.unit_price)} = ${formatGHS(item.line_total)}${deductedNote}`
      );
    }
    if (item.dosage_instruction) {
      lines.push(`   Dosage: ${item.dosage_instruction}`);
    }
    lines.push(`   Batch: ${item.batch_number} | Exp: ${formatDate(item.expiry_date)}`);
  });

  lines.push(`----------------------------`);
  lines.push(`*TOTAL: ${formatGHS(sale.total_amount)}*${isVoided ? ' (CANCELED)' : ''}`);
  if (sale.is_credit && !isVoided) {
    const balance = Math.max(0, sale.total_amount - sale.credit_paid);
    lines.push(`Paid: ${formatGHS(sale.credit_paid)}`);
    lines.push(`*Balance Owed: ${formatGHS(balance)}*`);
  }
  lines.push('');
  lines.push(`Thank you for visiting ${profile.pharmacy_name}. Get well soon!`);

  return lines.join('\n');
}

export function buildSupplierRestockWhatsAppText(
  supplier: Supplier,
  profile: PharmacyProfile,
  lowStockItems: Medicine[]
): string {
  const lines: string[] = [
    `Hello ${supplier.name},`,
    '',
    `This is *${profile.pharmacy_name}*${profile.location ? ` (${profile.location})` : ''}.`,
    `We would like to request a restock of medicines:`,
    '',
  ];

  if (lowStockItems.length > 0) {
    lowStockItems.forEach((med, idx) => {
      const label = med.strength ? `${med.name} ${med.strength}` : med.name;
      lines.push(`${idx + 1}. ${label} (current stock: ${med.stock_quantity})`);
    });
    lines.push('');
  } else {
    lines.push('- Please send your latest price list and stock availability.');
    lines.push('');
  }

  lines.push(`Kindly confirm availability, prices, and delivery time.`);
  if (profile.pharmacist_name) {
    lines.push(`Thank you,`);
    lines.push(`${profile.pharmacist_name}`);
  }
  if (profile.phone) {
    lines.push(`Tel: ${profile.phone}`);
  }

  return lines.join('\n');
}

const RECEIPT_SUFFIX_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 unambiguous chars
const RECEIPT_SUFFIX_LENGTH = 8; // 32^8 = 1,099,511,627,776 combinations per day

export function generateReceiptNumber(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');

  let suffix = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(RECEIPT_SUFFIX_LENGTH);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < RECEIPT_SUFFIX_LENGTH; i++) {
      // 256 is evenly divisible by 32, so masking with 31 has zero modulo bias.
      suffix += RECEIPT_SUFFIX_CHARS[bytes[i] & 31];
    }
  } else {
    for (let i = 0; i < RECEIPT_SUFFIX_LENGTH; i++) {
      suffix += RECEIPT_SUFFIX_CHARS[Math.floor(Math.random() * RECEIPT_SUFFIX_CHARS.length)];
    }
  }

  return `PM-${y}${m}${d}-${suffix}`;
}
