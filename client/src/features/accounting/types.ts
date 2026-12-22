// Tipos de las respuestas de la API de tesorería (contabilidad, cuotas, eventos y campamentos).
import type { UnitRef } from '../../lib/types';

export interface AccountRow {
  id: string;
  name: string;
  type: 'efectivo' | 'banco' | 'billetera';
  holder: string | null;
  /** Unidad dueña (la caja de la unidad); null = cuenta del Grupo. */
  unitId: string | null;
  unit?: UnitLite | null;
  /** Quién lleva la plata de esa unidad (rol "Finanzas de la unidad"). */
  managers?: string[];
  initialBalance: number;
  initialDate: string | null;
  active: boolean;
  notes: string | null;
  balance: number | null;
}
export interface UnitLite {
  id: string;
  code: string;
  name: string;
  branch: string;
}
export interface CategoryRow {
  id: string;
  code: string | null;
  name: string;
  kind: 'ingreso' | 'egreso';
  active: boolean;
  sortOrder: number;
}
export interface MovementRow {
  id: string;
  date: string;
  kind: 'ingreso' | 'egreso';
  accountId: string;
  categoryId: string | null;
  amount: number;
  description: string | null;
  receiptUrl: string | null;
  eventId: string | null;
  campId: string | null;
  campRubro: string | null;
  paymentId: string | null;
  transferGroup: string | null;
  reversesId: string | null;
  voided: boolean;
  closed?: boolean;
  /** Gasto que pagó un educador/a de su bolsillo y qué pasa con esa plata. */
  paidByAdultId?: string | null;
  reimbursement?: 'pendiente' | 'devuelto' | 'donado' | null;
  reimbursedAt?: string | null;
  /** Donación automática de un gasto que el educador/a no quiso que le devuelvan. */
  donationOfId?: string | null;
  paidBy?: { id: string; firstName: string; lastName: string } | null;
  /** Gasto de campamento: línea del presupuesto, cuánto se compró y por qué salió distinto. */
  campBudgetLineId?: string | null;
  quantity?: number | null;
  budgetNote?: string | null;
  account?: { id: string; name: string; unitId?: string | null } | null;
  category?: { id: string; name: string } | null;
  event?: { id: string; name: string } | null;
  camp?: { id: string; name: string } | null;
  payment?: { id: string; receiptNumber: string; memberId: string } | null;
  createdBy?: { id: string; name: string } | null;
}
export interface ChargeRow {
  id: string;
  memberId: string;
  concept: 'cuota' | 'afiliacion' | 'campamento' | 'otro';
  period: string | null;
  description: string | null;
  amount: number;
  paidAmount: number;
  dueDate: string | null;
  campId: string | null;
  status: 'pendiente' | 'parcial' | 'pagado' | 'anulado';
  camp?: { id: string; name: string } | null;
}
export interface PaymentRow {
  id: string;
  memberId: string;
  date: string;
  amount: number;
  method: string;
  receiptNumber: string;
  payerName: string | null;
  notes: string | null;
  voided: boolean;
  voidedAt: string | null;
  account?: { id: string; name: string } | null;
  allocations?: { id: string; amount: number; charge?: { id: string; concept: string; period: string | null; description: string | null } | null }[];
}
export interface MemberAccount {
  member: { id: string; firstName: string; lastName: string; unitId: string | null; status: string; unit: UnitRef | null };
  setting: { discountPct: number; note: string | null };
  charges: ChargeRow[];
  payments: PaymentRow[];
  totals: { charged: number; paid: number; balance: number; overdue: number };
  payerSuggestion: string | null;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}
type PersonName = { id: string; firstName: string; lastName: string };
export interface Receipt extends Omit<PaymentRow, 'allocations' | 'memberId'> {
  memberId: string | null;
  adultId: string | null;
  /** El chico a cuyo nombre quedó el pago (null si pagó un adulto). */
  member: (PersonName & { dni: string | null; unit: UnitRef | null }) | null;
  adult: (PersonName & { dni: string | null }) | null;
  allocations?: {
    id: string;
    amount: number;
    charge?: { id: string; concept: string; period: string | null; description: string | null; member?: PersonName | null; adult?: PersonName | null } | null;
  }[];
  /** Lo que quedó a favor (sin usar) de este pago. */
  left: number;
  /** Factura C de ARCA (y su nota de crédito, si se anuló el cobro). */
  invoices?: InvoiceBrief[];
  canRetryInvoice?: boolean;
}

export type InvoiceStatus = 'pendiente' | 'autorizada' | 'rechazada' | 'error' | 'anulada';
export interface InvoiceBrief {
  id: string;
  kind: 'factura' | 'nota';
  status: InvoiceStatus;
  environment: 'homologacion' | 'produccion';
  number: number | null;
  pointOfSale: number;
  amount: number;
  date: string;
  docNumber: string | null;
  message: string | null;
}

/** La factura completa, para imprimir. */
export interface InvoiceFull extends InvoiceBrief {
  cbteType: number;
  serviceFrom: string;
  serviceTo: string;
  docType: number;
  recipientName: string | null;
  description: string | null;
  cae: string | null;
  caeDue: string | null;
  qr: string | null;
  canRetry: boolean;
  issuer: { cuit: string; businessName: string; address: string; ivaCondition: string; iibb: string; activityStart: string | null };
  payment: { id: string; receiptNumber: string | null; method: string; date: string; amount: number } | null;
  cancels: { id: string; cbteType: number; pointOfSale: number; number: number | null; date: string } | null;
}

/** 00007-00000012 */
export const invoiceNumber = (pto: number, n: number | null) => `${String(pto).padStart(5, '0')}-${n == null ? '········' : String(n).padStart(8, '0')}`;
