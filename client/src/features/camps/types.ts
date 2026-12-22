import type { Branch, CampModelItem, CampPermitTextKey, CampRubro, CampSupportVehicle, CampStatus, CampType, DocStatus, Meal, SignatureData } from '@shared';
import type { UnitRef } from '../../lib/types';
import type { MovementRow } from '../accounting/types';
import type { AdultMini } from '../events/types';

export interface CampListItem {
  id: string;
  name: string;
  type: CampType;
  startDate: string;
  endDate: string;
  nights: number;
  status: CampStatus;
  cost: number;
  ownerUnit: UnitRef | null;
  /** Si es el campamento de una unidad dentro del campamento del Grupo. */
  parentCampId: string | null;
  units: UnitRef[];
  place: string | null;
  responsible: AdultMini | null;
  enrolled: { members: number; adults: number };
}

export interface CampSiteRow {
  id: string;
  name: string;
  location: string | null;
  address: string | null;
  contact: string | null;
  capacity: number | null;
  services: string | null;
  link: string | null;
  notes: string | null;
  camps?: number;
  rating?: number | null;
  lastUsed?: string | null;
}

export interface LegajoRow {
  id: string;
  kind: 'protagonista' | 'adulto';
  member: { id: string; firstName: string; lastName: string; dni: string | null; unitId: string | null; birthDate: string | null; unit: UnitRef | null; smallGroup: { id: string; name: string } | null } | null;
  adult: (AdultMini & { dni: string | null }) | null;
  cost: number;
  discountPct: number;
  /** Descuento por hermano (el mayor paga entero). */
  siblingDiscount: number;
  net: number;
  /** Lo que se le cobra: su único cargo o la suma de sus cuotas (con cada cuota). */
  charge: {
    id: string | null;
    amount: number;
    paid: number;
    status: 'pendiente' | 'parcial' | 'pagado' | 'anulado';
    installments: { id: string; n: number | null; amount: number; paid: number; status: 'pendiente' | 'parcial' | 'pagado' | 'anulado'; dueDate: string | null }[];
  } | null;
  authorizationPresented: boolean;
  authorizationDate: string | null;
  /** Autorización firmada en la app (si hay). */
  signedAuthorization: { id: string; status: 'firmada' | 'completa' | 'anulada'; signedAt: string; signerName: string; hasAval: boolean } | null;
  dniPresented: boolean;
  fichaMedica: DocStatus | null;
  complete: boolean;
  notes: string | null;
}

export interface CampBudgetRow {
  id: string;
  rubro: CampRubro;
  concept: string;
  planned: number;
  section: string | null;
  unitPrice: number | null;
  quantity: number | null;
  perPerson: number | null;
  notes: string | null;
  /** Lo gastado en esta línea (gastos enlazados; null = todavía nada). */
  spent?: number | null;
  /** Cuánto se compró (si los gastos lo dicen). */
  bought?: number | null;
  expenses?: number;
  /** Por qué salió distinto (lo que anotaron en los gastos). */
  reasons?: string[];
}
export interface CampReimbursement {
  adult: { id: string; firstName: string; lastName: string };
  /** Hay que devolverle. */
  pending: number;
  returned: number;
  /** No quiso que se lo devuelvan. */
  donated: number;
  count: number;
  canSettle: boolean;
}
export interface CampMenuRow {
  id: string;
  day: string | null;
  meal: Meal;
  dish: string;
  notes: string | null;
}
export interface CampShoppingRow {
  id: string;
  item: string;
  quantity: string | null;
  bought: boolean;
  notes: string | null;
}

/** Precio y cuotas del campamento (los pone Administración en el campamento del Grupo). */
export interface CampFeePlan {
  campId: string;
  name: string;
  /** true: es este campamento; false: es el del Grupo del que cuelga. */
  here: boolean;
  cost: number;
  adultCost: number;
  siblingDiscount: number;
  installments: { dueDate: string; amount: number }[];
}

export interface CampDetail {
  id: string;
  name: string;
  type: CampType;
  ownerUnitId: string | null;
  startDate: string;
  endDate: string;
  nights: number;
  campSiteId: string | null;
  place: string | null;
  responsibleAdultId: string | null;
  cost: number;
  status: CampStatus;
  approvedAt: string | null;
  approvedBy: { id: string; name: string } | null;
  description: string | null;
  transportCompany: string | null;
  transportContact: string | null;
  transportSchedule: string | null;
  transportNotes: string | null;
  materials: string | null;
  resultNotes: string | null;
  siteRating: number | null;
  siteReview: string | null;
  renderedAt: string | null;
  ownerUnit: UnitRef | null;
  units: UnitRef[];
  site: CampSiteRow | null;
  responsible: AdultMini | null;
  /** Si el/la Jefe/a de Campo tiene la Insignia de Madera en Programa (null si no hay nadie elegido). */
  responsibleWoodBadge: boolean | null;
  legajo: LegajoRow[];
  program: CampProgram;
  budgetLines: CampBudgetRow[];
  /** Gastos que no están enlazados a ninguna línea del presupuesto. */
  unlinkedExpense?: { total: number; count: number };
  reimbursements?: CampReimbursement[];
  /** Quién puede haber pagado un gasto de su bolsillo (adultos inscriptos y educadores de las unidades). */
  payers?: { id: string; firstName: string; lastName: string }[];
  byRubro: { rubro: CampRubro; planned: number; actual: number }[];
  menu: CampMenuRow[];
  shopping: CampShoppingRow[];
  movements: MovementRow[];
  totals: {
    planned: number;
    realExpense: number;
    realIncome: number;
    expectedIncome: number;
    collected: number;
    resultado: number;
    participants: number;
    incomplete: number;
  };
  canEdit: boolean;
  canDelete: boolean;
  canApprove: boolean;
  canRecord: boolean;
  /** El campamento del Grupo del que cuelga (el de una unidad dentro del anual). */
  parentCampId: string | null;
  parentCamp: { id: string; name: string; startDate: string; endDate: string } | null;
  /** Campamento del Grupo: los de cada unidad que cuelgan de él. */
  childCamps: { id: string; name: string; status: CampStatus; ownerUnit: UnitRef | null; enrolled: { members: number; adults: number } }[];
  /** Unidades para las que puede armar su campamento dentro de este (si es del Grupo). */
  unitCampOptions: (UnitRef & { code: string })[];
  canEditGrid: boolean;
  /** Lo paga el fondo de programa de la unidad. */
  paidByFund: boolean;
  adultCost: number;
  siblingDiscount: number;
  installments: { dueDate: string; amount: number }[];
  feePlan: CampFeePlan | null;
  canEditFeePlan: boolean;
  /** Si lo paga el fondo: cómo viene la caja de la unidad (solo si la puede ver). */
  fund: UnitForecast | null;
}

/** La caja de una unidad: saldo, fondo de programa del año, campamentos que paga y lo que queda. */
export interface UnitForecast {
  year: number;
  balance: number;
  accounts: { id: string; name: string; type: string; holder: string | null; active: boolean; balance: number }[];
  fund: { share: number; monthly: number; hasPlan: boolean; cuotas: number; accrued: number; delivered: number; pending: number };
  camps: { id: string; name: string; startDate: string; endDate: string; status: CampStatus; planned: number; spent: number; remaining: number }[];
  committed: number;
  available: number;
}

/** Un día de la grilla común del Grupo. */
export interface GridDay {
  date: string;
  serviceUnitIds: string[];
  serviceText: string | null;
  serviceLabel: string;
  theme: string | null;
  items: { time: string; title: string; durationMin: number | null; color?: string | null }[];
  notes: string | null;
}
/** La grilla que rige un campamento: la suya o la del campamento del Grupo del que cuelga. */
export interface CampGrid {
  campId: string | null;
  campName: string | null;
  own: boolean;
  days: GridDay[];
}
/** El día modelo de los campamentos (lo define Jefatura). */
export interface ModelDay {
  items: CampModelItem[];
  custom: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  canEdit: boolean;
}

/** Permiso de Acampe: lo cargado a mano (o propuesto por la app) y lo que sale solo del campamento. */
export interface CampPermit {
  saved: boolean;
  values: Record<CampPermitTextKey, string> & { moreVehicles: CampSupportVehicle[] };
  /** Los datos del lugar se tomaron del permiso de este otro campamento en el mismo lugar. */
  copiedFrom: { id: string; name: string } | null;
  auto: {
    group: { number: string; name: string; district: string; zone: string };
    branches: Record<Branch, number>;
    beneficiaries: number;
    leaders: number;
    chief: { id: string; name: string; dni: string | null } | null;
  };
  canEdit: boolean;
  /** Firma en pantalla del Jefe/a de Campo. `valid`: sigue valiendo para los datos de hoy (si no, no sale en el PDF). */
  signature: { name: string; signedAt: string; onDeviceOf: string | null; reused: boolean; valid: boolean; data: SignatureData } | null;
  sign: {
    /** Quien tiene la sesión es el Jefe/a de Campo. */
    isChief: boolean;
    canSign: boolean;
    /** Su última firma ya registrada en la app (solo se le muestra a su dueño). */
    saved: { signature: SignatureData; signedAt: string } | null;
  };
}

/** Programa y cronograma: cada día del campamento es el programa del día de la unidad. */
export interface CampProgramItem {
  id: string;
  time: string | null;
  title: string | null;
  durationMin: number | null;
  notes: string | null;
  materials: string | null;
  color: string | null;
  responsible: AdultMini | null;
  responsibleText: string | null;
  sheet: { id: string; code: string; name: string; status: string } | null;
}
export interface CampProgram {
  units: { unit: UnitRef; canView: boolean; canEdit: boolean }[];
  days: { id: string; unitId: string; date: string; notes: string | null; items: CampProgramItem[] }[];
  sheets: { id: string; code: string; name: string; date: string | null; status: string; unitId: string | null; inSchedule: boolean; canView: boolean }[];
  grid: CampGrid;
}
