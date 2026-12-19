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
  payments: FamilyPayment[];
  payerName: string;
  canVoid: boolean;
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
}

export interface CajaView {
  month: string;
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
