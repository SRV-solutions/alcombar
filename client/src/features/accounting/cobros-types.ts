import type { InvoiceBrief } from './types';
import type { PaymentMethod, PersonKind } from '@shared';

/** Resultado del buscador de Cobrar (chico o adulto). */
export interface CobroHit {
  kind: PersonKind;
  id: string;
  firstName: string;
  lastName: string;
  dniEnd: string | null;
  active: boolean;
  unit: { name: string; code: string; branch: string } | null;
  family: { id: string; name: string } | null;
  owed: number;
}

export interface FamilyCharge {
  id: string;
  concept: string;
  period: string | null;
  label: string;
  amount: number;
  paid: number;
  owed: number;
  dueDate: string | null;
  overdue: boolean;
  /** Número de cuota del campamento (null en los demás cargos). */
  campInstallment: number | null;
}

/** Campamento en cuotas que se está cobrando: si la persona va o no. */
export interface FamilyCamp {
  planId: string;
  name: string;
  startDate: string;
  going: boolean;
  total: number;
  paid: number;
}

export interface FamilyPersonView {
  kind: PersonKind;
  id: string;
  firstName: string;
  lastName: string;
  dni: string | null;
  birthDate: string | null;
  status: string;
  active: boolean;
  unit: { id: string; code: string; name: string; branch: string } | null;
  charges: FamilyCharge[];
  camps: FamilyCamp[];
}

export interface FamilyPayment {
  id: string;
  date: string;
  amount: number;
  method: PaymentMethod;
  receiptNumber: string | null;
  voided: boolean;
  lines: { amount: number; label: string; who: string | null }[];
  left: number;
}

export interface FamilyView {
  family: { id: string; name: string } | null;
  people: FamilyPersonView[];
  credit: number;
  /** De qué recibo (y de qué día) viene cada parte del saldo a favor. */
  credits: { paymentId: string; date: string; receiptNumber: string | null; rest: number }[];
  payments: FamilyPayment[];
  payerName: string;
  canVoid: boolean;
  /** Factura C de ARCA encendida (null: apagada) y el último DNI que se usó para esta familia. */
  invoicing: { environment: 'homologacion' | 'produccion'; lastDni: string | null } | null;
}

export interface CashConceptRow {
  id: string;
  code: number;
  name: string;
  kind: 'ingreso' | 'egreso';
  chargeConcept: string | null;
  category: { id: string; name: string } | null;
}

export interface CobroInicio {
  today: { receipts: number; total: number };
  plan: { year: number; monthlyAmount: number; siblingDiscountAmount: number; months: number[] } | null;
  monthStatus: { year: number; month: number; label: string; generated: boolean; canGenerate: boolean } | null;
}

export interface CobroResult {
  paymentId: string | null;
  receiptNumber: string | null;
  creditUsed: number;
  left: number;
  paidCharges: number;
  stillOwed: number;
  invoice: InvoiceBrief | null;
}

export interface CajaView {
  month: string;
  /** Vista de todo el año (null: un mes). */
  year: string | null;
  byMonth: { month: string; ingreso: number; egreso: number }[];
  accounts: { id: string; name: string; type: string; balance: number; start: number }[];
  total: number;
  start: number;
  totals: { ingreso: number; egreso: number };
  byConcept: { key: string; code: number | null; name: string; ingreso: number; egreso: number }[];
  movements: {
    id: string;
    date: string;
    kind: 'ingreso' | 'egreso';
    amount: number;
    description: string | null;
    voided: boolean;
    reversesId: string | null;
    concept: { code: number; name: string } | null;
    category: string | null;
    account: string | null;
    payment: { id: string; receiptNumber: string | null } | null;
  }[];
  canCreate: boolean;
  canVoid: boolean;
  methods: Partial<Record<PaymentMethod, { id: string; name: string } | null>>;
}
