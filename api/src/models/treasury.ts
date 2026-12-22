/**
 * Modelos de las etapas 5 y 6: contabilidad, cuotas y pagos, eventos y campamentos.
 * Se registran al importarse (lo hacen las rutas de accounting/events/camps).
 * Los montos (NUMERIC) se leen como número.
 */
import { DataTypes, Model, type ModelAttributeColumnOptions } from 'sequelize';
import { Adult, Member, sequelize, Unit, User } from './index';

const { UUID, UUIDV4, STRING, TEXT, BOOLEAN, INTEGER, DATE, DATEONLY, DECIMAL, JSONB } = DataTypes;
const id = { type: UUID, defaultValue: UUIDV4, primaryKey: true };
const ts = { createdAt: DATE, updatedAt: DATE };
const soft = { ...ts, deletedAt: DATE };

/** Columna de dinero: NUMERIC(12,2) que se lee como number. */
function money(field: string): ModelAttributeColumnOptions {
  return {
    type: DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 0,
    get(this: Model) {
      const v = this.getDataValue(field as never) as unknown;
      return v === null || v === undefined ? 0 : Number(v);
    },
  };
}

// ======================= CONTABILIDAD =======================
export class Account extends Model {
  declare id: string;
  declare name: string;
  declare type: string;
  declare holder: string | null;
  /** Unidad dueña de la cuenta (caja de la unidad); null = cuenta del Grupo. */
  declare unitId: string | null;
  declare unit?: Unit | null;
  declare initialBalance: number;
  declare initialDate: string | null;
  declare active: boolean;
  declare notes: string | null;
}
Account.init(
  {
    id,
    name: { type: STRING(80), allowNull: false },
    type: { type: STRING(20), allowNull: false, defaultValue: 'efectivo' },
    holder: STRING(120),
    initialBalance: money('initialBalance'),
    initialDate: DATEONLY,
    active: { type: BOOLEAN, allowNull: false, defaultValue: true },
    notes: TEXT,
    ...soft,
  },
  { sequelize, tableName: 'accounts', modelName: 'Account' },
);

export class Category extends Model {
  declare id: string;
  declare code: string | null;
  declare name: string;
  declare kind: 'ingreso' | 'egreso';
  declare active: boolean;
  declare sortOrder: number;
}
Category.init(
  {
    id,
    code: STRING(40),
    name: { type: STRING(80), allowNull: false },
    kind: { type: STRING(10), allowNull: false },
    active: { type: BOOLEAN, allowNull: false, defaultValue: true },
    sortOrder: { type: INTEGER, allowNull: false, defaultValue: 0 },
    ...soft,
  },
  { sequelize, tableName: 'categories', modelName: 'Category' },
);

export class Movement extends Model {
  declare id: string;
  declare date: string;
  declare kind: 'ingreso' | 'egreso';
  declare accountId: string;
  declare categoryId: string | null;
  declare amount: number;
  declare description: string | null;
  declare receiptUrl: string | null;
  declare eventId: string | null;
  declare campId: string | null;
  declare campRubro: string | null;
  declare paymentId: string | null;
  declare transferGroup: string | null;
  declare reversesId: string | null;
  /** La transferencia del Grupo a una unidad es la entrega de su fondo de programa de ese año. */
  declare programFundYear: number | null;
  declare voided: boolean;
  declare createdByUserId: string | null;
  /** Gasto que pagó un educador/a de su bolsillo (null = salió de la cuenta). */
  declare paidByAdultId: string | null;
  /** pendiente = hay que devolvérselo de la cuenta del gasto; devuelto; donado = no quiere que se lo devuelvan. */
  declare reimbursement: 'pendiente' | 'devuelto' | 'donado' | null;
  declare reimbursedAt: string | null;
  /** La donación automática (ingreso en la misma cuenta) del gasto que un educador/a no quiso que le devuelvan. */
  declare donationOfId: string | null;
  /** Gasto de campamento: la línea del presupuesto que cubre, cuánto se compró y por qué salió distinto. */
  declare campBudgetLineId: string | null;
  declare quantity: number | null;
  declare budgetNote: string | null;
  declare paidBy?: Adult | null;
  /** Concepto de la caja (código del Excel de Secretaría). */
  declare cashConceptId: string | null;
  /** De dónde vino (excel-2026 = carga del Excel; null = cargado en la app). */
  declare source: string | null;
  declare createdAt: Date;
  declare cashConcept?: CashConcept | null;
  declare payment?: Payment | null;
  declare account?: Account;
  declare category?: Category | null;
  declare createdBy?: User | null;
}
Movement.init(
  {
    id,
    date: { type: DATEONLY, allowNull: false },
    kind: { type: STRING(10), allowNull: false },
    amount: money('amount'),
    description: STRING(300),
    receiptUrl: STRING(500),
    campRubro: STRING(20),
    transferGroup: UUID,
    reversesId: UUID,
    programFundYear: INTEGER,
    voided: { type: BOOLEAN, allowNull: false, defaultValue: false },
    reimbursement: STRING(12),
    reimbursedAt: DATEONLY,
    quantity: {
      type: DECIMAL(12, 3),
      get(this: Model) {
        const v = this.getDataValue('quantity' as never) as unknown;
        return v === null || v === undefined ? null : Number(v);
      },
    },
    budgetNote: STRING(300),
    source: STRING(20),
    ...soft,
  },
  { sequelize, tableName: 'transactions', modelName: 'Movement' },
);

export class PeriodClose extends Model {
  declare id: string;
  declare year: number;
  declare month: number;
  declare closedByUserId: string | null;
  declare notes: string | null;
  declare createdAt: Date;
  declare closedBy?: User | null;
}
PeriodClose.init(
  { id, year: { type: INTEGER, allowNull: false }, month: { type: INTEGER, allowNull: false }, notes: TEXT, ...ts },
  { sequelize, tableName: 'period_closes', modelName: 'PeriodClose', paranoid: false },
);

export class Budget extends Model {
  declare id: string;
  declare year: number;
  declare status: 'borrador' | 'aprobado';
  declare approvedAt: Date | null;
  declare approvedByUserId: string | null;
  declare notes: string | null;
  declare lines?: BudgetLine[];
}
Budget.init(
  {
    id,
    year: { type: INTEGER, allowNull: false },
    status: { type: STRING(12), allowNull: false, defaultValue: 'borrador' },
    approvedAt: DATE,
    notes: TEXT,
    ...soft,
  },
  { sequelize, tableName: 'budgets', modelName: 'Budget' },
);

export class BudgetLine extends Model {
  declare id: string;
  declare budgetId: string;
  declare categoryId: string;
  declare amount: number;
  declare notes: string | null;
}
BudgetLine.init(
  { id, amount: money('amount'), notes: STRING(300), ...ts },
  { sequelize, tableName: 'budget_lines', modelName: 'BudgetLine', paranoid: false },
);

// ======================= CUOTAS Y PAGOS =======================
export class FeePlan extends Model {
  declare id: string;
  declare year: number;
  declare monthlyAmount: number;
  declare months: number[];
  declare affiliationAmount: number;
  /** De cada cuota, cuánto va al fondo de programa de la unidad del protagonista. */
  declare programShare: number;
  declare siblingDiscountPct: number;
  /** Descuento por hermano en pesos (el mayor paga completo; cada hermano menor, esto menos). */
  declare siblingDiscountAmount: number;
  declare dueDay: number;
  declare notes: string | null;
}
FeePlan.init(
  {
    id,
    year: { type: INTEGER, allowNull: false },
    monthlyAmount: money('monthlyAmount'),
    months: { type: JSONB, allowNull: false, defaultValue: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
    affiliationAmount: money('affiliationAmount'),
    programShare: money('programShare'),
    siblingDiscountPct: { type: INTEGER, allowNull: false, defaultValue: 0 },
    siblingDiscountAmount: money('siblingDiscountAmount'),
    dueDay: { type: INTEGER, allowNull: false, defaultValue: 10 },
    notes: TEXT,
    ...soft,
  },
  { sequelize, tableName: 'fee_plans', modelName: 'FeePlan' },
);

export class MemberFeeSetting extends Model {
  declare id: string;
  declare memberId: string;
  declare discountPct: number;
  declare note: string | null;
  declare member?: Member;
}
MemberFeeSetting.init(
  { id, discountPct: { type: INTEGER, allowNull: false, defaultValue: 0 }, note: TEXT, ...soft },
  { sequelize, tableName: 'member_fee_settings', modelName: 'MemberFeeSetting' },
);

export class Charge extends Model {
  declare id: string;
  /** De quién es: un protagonista o un adulto (uno de los dos). */
  declare memberId: string | null;
  declare adultId: string | null;
  declare cashConceptId: string | null;
  declare source: string | null;
  declare concept: 'cuota' | 'afiliacion' | 'campamento' | 'otro';
  declare period: string | null;
  declare description: string | null;
  declare amount: number;
  declare paidAmount: number;
  declare dueDate: string | null;
  declare campId: string | null;
  /** Cuota del campamento: de qué inscripción es y qué número de cuota (null en los demás cargos). */
  declare campEnrollmentId: string | null;
  declare installment: number | null;
  declare status: 'pendiente' | 'parcial' | 'pagado' | 'anulado';
  declare createdAt: Date;
  declare member?: Member | null;
  declare adult?: Adult | null;
  declare cashConcept?: CashConcept | null;
  declare camp?: Camp | null;
}
Charge.init(
  {
    id,
    concept: { type: STRING(20), allowNull: false },
    period: STRING(7),
    description: STRING(200),
    amount: money('amount'),
    paidAmount: money('paidAmount'),
    dueDate: DATEONLY,
    installment: INTEGER,
    status: { type: STRING(10), allowNull: false, defaultValue: 'pendiente' },
    source: STRING(20),
    ...soft,
  },
  { sequelize, tableName: 'charges', modelName: 'Charge' },
);

export class Payment extends Model {
  declare id: string;
  /** Quién pagó (para el recibo y el saldo a favor): un protagonista, un adulto o nadie en particular. */
  declare memberId: string | null;
  declare adultId: string | null;
  declare date: string;
  declare amount: number;
  declare method: string;
  declare accountId: string;
  /** R-<año>-0001; null = registro sin recibo (del Excel). */
  declare receiptNumber: string | null;
  declare source: string | null;
  declare payerName: string | null;
  declare notes: string | null;
  declare voided: boolean;
  declare voidedAt: Date | null;
  declare createdAt: Date;
  declare member?: Member | null;
  declare adult?: Adult | null;
  declare account?: Account;
  declare allocations?: PaymentAllocation[];
}
Payment.init(
  {
    id,
    date: { type: DATEONLY, allowNull: false },
    amount: money('amount'),
    method: { type: STRING(20), allowNull: false, defaultValue: 'efectivo' },
    receiptNumber: STRING(20),
    payerName: STRING(160),
    notes: TEXT,
    voided: { type: BOOLEAN, allowNull: false, defaultValue: false },
    voidedAt: DATE,
    source: STRING(20),
    ...soft,
  },
  { sequelize, tableName: 'payments', modelName: 'Payment' },
);

export class PaymentAllocation extends Model {
  declare id: string;
  declare paymentId: string;
  declare chargeId: string;
  declare amount: number;
  declare charge?: Charge;
}
PaymentAllocation.init(
  { id, amount: money('amount'), ...ts },
  { sequelize, tableName: 'payment_allocations', modelName: 'PaymentAllocation', paranoid: false },
);

/** Familia para cobrar: chicos y adultos que pagan juntos (descuento por hermano, cobrar a todos a la vez). */
export class Family extends Model {
  declare id: string;
  declare name: string;
  /** excel-2026 = armada con los recibos del Excel; null = armada en la app. */
  declare source: string | null;
  declare people?: FamilyPerson[];
}
Family.init({ id, name: { type: STRING(120), allowNull: false }, source: STRING(20), ...soft }, { sequelize, tableName: 'families', modelName: 'Family' });

export class FamilyPerson extends Model {
  declare id: string;
  declare familyId: string;
  declare memberId: string | null;
  declare adultId: string | null;
  declare member?: Member | null;
  declare adult?: Adult | null;
  declare family?: Family;
}
FamilyPerson.init({ id, ...ts }, { sequelize, tableName: 'family_people', modelName: 'FamilyPerson', paranoid: false });

/** Concepto de la caja: los códigos del Excel de Secretaría (1003 cuota marzo, 4002 mantenimiento…). */
export class CashConcept extends Model {
  declare id: string;
  declare code: number;
  declare name: string;
  declare kind: 'ingreso' | 'egreso';
  declare categoryId: string | null;
  /** Si se le cobra a una persona: tipo de cargo que genera (cuota, afiliacion, campamento, otro). */
  declare chargeConcept: 'cuota' | 'afiliacion' | 'campamento' | 'otro' | null;
  declare active: boolean;
  declare category?: Category | null;
}
CashConcept.init(
  {
    id,
    code: { type: INTEGER, allowNull: false },
    name: { type: STRING(160), allowNull: false },
    kind: { type: STRING(10), allowNull: false },
    chargeConcept: STRING(20),
    active: { type: BOOLEAN, allowNull: false, defaultValue: true },
    ...soft,
  },
  { sequelize, tableName: 'cash_concepts', modelName: 'CashConcept' },
);

// ======================= EVENTOS =======================
export class GroupEvent extends Model {
  declare id: string;
  declare name: string;
  declare type: string;
  declare date: string | null;
  declare place: string | null;
  declare responsibleAdultId: string | null;
  declare status: 'planificacion' | 'en_curso' | 'rendido';
  declare description: string | null;
  declare resultNotes: string | null;
  declare evaluation: string | null;
  declare renderedAt: Date | null;
  declare responsible?: Adult | null;
  declare tasks?: EventTask[];
  declare budgetLines?: EventBudgetLine[];
}
GroupEvent.init(
  {
    id,
    name: { type: STRING(160), allowNull: false },
    type: { type: STRING(20), allowNull: false, defaultValue: 'otro' },
    date: DATEONLY,
    place: STRING(200),
    status: { type: STRING(20), allowNull: false, defaultValue: 'planificacion' },
    description: TEXT,
    resultNotes: TEXT,
    evaluation: TEXT,
    renderedAt: DATE,
    ...soft,
  },
  { sequelize, tableName: 'events', modelName: 'Event' },
);

export class EventTask extends Model {
  declare id: string;
  declare eventId: string;
  declare kind: 'tarea' | 'compra';
  declare title: string;
  declare responsibleAdultId: string | null;
  declare dueDate: string | null;
  declare done: boolean;
  declare notes: string | null;
  declare responsible?: Adult | null;
}
EventTask.init(
  {
    id,
    kind: { type: STRING(10), allowNull: false, defaultValue: 'tarea' },
    title: { type: STRING(200), allowNull: false },
    dueDate: DATEONLY,
    done: { type: BOOLEAN, allowNull: false, defaultValue: false },
    notes: TEXT,
    ...soft,
  },
  { sequelize, tableName: 'event_tasks', modelName: 'EventTask' },
);

export class EventBudgetLine extends Model {
  declare id: string;
  declare eventId: string;
  declare concept: string;
  declare kind: 'ingreso' | 'egreso';
  declare planned: number;
}
EventBudgetLine.init(
  { id, concept: { type: STRING(160), allowNull: false }, kind: { type: STRING(10), allowNull: false }, planned: money('planned'), ...soft },
  { sequelize, tableName: 'event_budget_lines', modelName: 'EventBudgetLine' },
);

// ======================= CAMPAMENTOS =======================
export class CampSite extends Model {
  declare id: string;
  declare name: string;
  declare location: string | null;
  declare address: string | null;
  declare contact: string | null;
  declare capacity: number | null;
  declare services: string | null;
  declare link: string | null;
  declare notes: string | null;
}
CampSite.init(
  {
    id,
    name: { type: STRING(160), allowNull: false },
    location: STRING(200),
    address: STRING(200),
    contact: STRING(200),
    capacity: INTEGER,
    services: TEXT,
    link: STRING(500),
    notes: TEXT,
    ...soft,
  },
  { sequelize, tableName: 'camp_sites', modelName: 'CampSite' },
);

/** Una cuota del campamento: cuándo vence y cuánto es para un chico a precio entero. */
export interface CampInstallment {
  dueDate: string;
  amount: number;
}

export class Camp extends Model {
  declare id: string;
  declare name: string;
  declare type: string;
  declare ownerUnitId: string | null;
  declare startDate: string;
  declare endDate: string;
  declare campSiteId: string | null;
  declare place: string | null;
  declare responsibleAdultId: string | null;
  declare cost: number;
  declare status: 'borrador' | 'aprobado' | 'realizado' | 'rendido';
  declare approvedAt: Date | null;
  declare approvedByUserId: string | null;
  declare description: string | null;
  declare transportCompany: string | null;
  declare transportContact: string | null;
  declare transportSchedule: string | null;
  declare transportNotes: string | null;
  declare materials: string | null;
  declare resultNotes: string | null;
  declare siteRating: number | null;
  declare siteReview: string | null;
  declare renderedAt: Date | null;
  /** Datos del Permiso de Acampe que no salen del resto del campamento (ver campPermitSchema). */
  declare permit: Record<string, unknown> | null;
  /** Firma en pantalla del Jefe/a de Campo sobre el Permiso de Acampe (ver lib/campPermit). */
  declare permitSignature: Record<string, unknown> | null;
  /** Lo paga el fondo de programa de la unidad: a los chicos no se les cobra. */
  declare paidByFund: boolean;
  /** Precio para los adultos que van (los chicos pagan `cost`). */
  declare adultCost: number;
  /** Cuánto menos paga cada hermano (el mayor paga entero). */
  declare siblingDiscount: number;
  /** Cuotas para un chico a precio entero (vacío: un solo pago). Las unidades que cuelgan usan las del Grupo. */
  declare installments: CampInstallment[];
  /** Adultos que Jefatura pone a cargo del camión: pueden armar la lista y hacer los controles. */
  declare truckAdultIds: string[];
  /** El campamento de una unidad que cuelga del campamento del Grupo (el anual). */
  declare parentCampId: string | null;
  declare parentCamp?: Camp | null;
  declare childCamps?: Camp[];
  declare ownerUnit?: Unit | null;
  declare site?: CampSite | null;
  declare responsible?: Adult | null;
  declare campUnits?: CampUnit[];
  declare approvedBy?: User | null;
}
Camp.init(
  {
    id,
    name: { type: STRING(160), allowNull: false },
    type: { type: STRING(20), allowNull: false, defaultValue: 'campamento' },
    startDate: { type: DATEONLY, allowNull: false },
    endDate: { type: DATEONLY, allowNull: false },
    place: STRING(200),
    cost: money('cost'),
    status: { type: STRING(20), allowNull: false, defaultValue: 'borrador' },
    approvedAt: DATE,
    description: TEXT,
    transportCompany: STRING(160),
    transportContact: STRING(160),
    transportSchedule: STRING(200),
    transportNotes: TEXT,
    materials: TEXT,
    resultNotes: TEXT,
    siteRating: INTEGER,
    siteReview: TEXT,
    renderedAt: DATE,
    permit: JSONB,
    permitSignature: JSONB,
    paidByFund: { type: BOOLEAN, allowNull: false, defaultValue: false },
    adultCost: money('adultCost'),
    siblingDiscount: money('siblingDiscount'),
    installments: { type: JSONB, allowNull: false, defaultValue: [] },
    truckAdultIds: { type: JSONB, allowNull: false, defaultValue: [] },
    ...soft,
  },
  { sequelize, tableName: 'camps', modelName: 'Camp' },
);

/** La grilla común de un día de campamento (la que baja Jefatura en el campamento del Grupo). */
export class CampDay extends Model {
  declare id: string;
  declare campId: string;
  declare date: string;
  /** Unidades de servicio ese día. */
  declare serviceUnitIds: string[];
  /** Cómo se dice el servicio si no es una unidad sola: «Todas», «Manadas»… */
  declare serviceText: string | null;
  /** Valor, testimonio o lema del día. */
  declare theme: string | null;
  /** Momentos de todos: [{ time, title, durationMin }]. */
  declare items: { time: string; title: string; durationMin: number | null; color?: string | null }[];
  declare notes: string | null;
}
CampDay.init(
  {
    id,
    date: { type: DATEONLY, allowNull: false },
    serviceUnitIds: { type: JSONB, allowNull: false, defaultValue: [] },
    serviceText: STRING(80),
    theme: STRING(200),
    items: { type: JSONB, allowNull: false, defaultValue: [] },
    notes: STRING(500),
    ...ts,
  },
  { sequelize, tableName: 'camp_days', modelName: 'CampDay', paranoid: false },
);

/** Lo que aprendimos en un campamento: algo que salió bien o algo para mejorar, con quién lo escribió. */
export class CampFeedback extends Model {
  declare id: string;
  declare campId: string;
  declare userId: string | null;
  declare kind: 'bien' | 'mejorar';
  declare text: string;
  declare createdAt: Date;
  declare author?: User | null;
}
CampFeedback.init(
  {
    id,
    kind: { type: STRING(12), allowNull: false, defaultValue: 'mejorar' },
    text: { type: STRING(1000), allowNull: false },
    ...ts,
  },
  { sequelize, tableName: 'camp_feedback', modelName: 'CampFeedback', paranoid: false },
);

/** Una cosa de la lista del camión (del inventario o escrita a mano) y cuántas van. */
export class CampTruckLine extends Model {
  declare id: string;
  declare campId: string;
  declare itemId: string | null;
  declare name: string;
  declare quantity: number;
  /** De quién es (null: del Grupo). */
  declare ownerUnitId: string | null;
  declare notes: string | null;
  declare sortOrder: number;
}
CampTruckLine.init(
  {
    id,
    itemId: UUID,
    name: { type: STRING(160), allowNull: false },
    quantity: { type: INTEGER, allowNull: false, defaultValue: 1 },
    ownerUnitId: UUID,
    notes: STRING(300),
    sortOrder: { type: INTEGER, allowNull: false, defaultValue: 0 },
    ...ts,
  },
  { sequelize, tableName: 'camp_truck_lines', modelName: 'CampTruckLine', paranoid: false },
);

/** Un control del camión: la carga en el Grupo, la descarga en el campamento, la carga para volver o la descarga al volver. */
export class CampTruckCheck extends Model {
  declare id: string;
  declare campId: string;
  declare stage: string;
  declare startedAt: Date | null;
  declare startedByUserId: string | null;
  declare closedAt: Date | null;
  declare closedByUserId: string | null;
  declare notes: string | null;
  declare counts?: CampTruckCount[];
  declare closedBy?: User | null;
}
CampTruckCheck.init(
  { id, stage: { type: STRING(20), allowNull: false }, startedAt: DATE, startedByUserId: UUID, closedAt: DATE, closedByUserId: UUID, notes: TEXT, ...ts },
  { sequelize, tableName: 'camp_truck_checks', modelName: 'CampTruckCheck', paranoid: false },
);

/** Lo contado de una cosa en un control: cuántas están (rotas incluidas) y cuántas rotas. */
export class CampTruckCount extends Model {
  declare id: string;
  declare checkId: string;
  declare lineId: string;
  declare count: number;
  declare broken: number;
  declare notes: string | null;
  declare checkedByUserId: string | null;
  declare checkedAt: Date;
  declare checkedBy?: User | null;
}
CampTruckCount.init(
  {
    id,
    count: { type: INTEGER, allowNull: false },
    broken: { type: INTEGER, allowNull: false, defaultValue: 0 },
    notes: STRING(300),
    checkedByUserId: UUID,
    checkedAt: { type: DATE, allowNull: false, defaultValue: DataTypes.NOW },
    ...ts,
  },
  { sequelize, tableName: 'camp_truck_counts', modelName: 'CampTruckCount', paranoid: false },
);

/** Ajustes del Grupo (clave → valor), como el día modelo de los campamentos. */
export class AppSetting extends Model {
  declare key: string;
  declare value: unknown;
  declare updatedByUserId: string | null;
}
AppSetting.init(
  { key: { type: STRING(60), primaryKey: true }, value: { type: JSONB, allowNull: false }, ...ts },
  { sequelize, tableName: 'app_settings', modelName: 'AppSetting', paranoid: false },
);

/** Factura electrónica de ARCA (Factura C) de la parte de un pago que fue a cuotas. */
export class Invoice extends Model {
  declare id: string;
  declare paymentId: string | null;
  /** En una Nota de Crédito C: la factura que cancela. */
  declare cancelsInvoiceId: string | null;
  declare environment: 'homologacion' | 'produccion';
  declare cbteType: number;
  declare pointOfSale: number;
  declare number: number | null;
  declare date: string;
  declare amount: number;
  declare serviceFrom: string;
  declare serviceTo: string;
  declare docType: number;
  declare docNumber: string;
  declare recipientName: string | null;
  declare description: string | null;
  declare status: 'pendiente' | 'autorizada' | 'rechazada' | 'error' | 'anulada';
  declare cae: string | null;
  declare caeDue: string | null;
  declare message: string | null;
  declare attempts: number;
  declare lastAttemptAt: Date | null;
  declare createdByUserId: string | null;
  declare createdAt: Date;
  declare payment?: Payment | null;
  declare cancels?: Invoice | null;
}
Invoice.init(
  {
    id,
    environment: { type: STRING(12), allowNull: false },
    cbteType: { type: INTEGER, allowNull: false, defaultValue: 11 },
    pointOfSale: { type: INTEGER, allowNull: false },
    number: INTEGER,
    date: { type: DATEONLY, allowNull: false },
    amount: money('amount'),
    serviceFrom: { type: DATEONLY, allowNull: false },
    serviceTo: { type: DATEONLY, allowNull: false },
    docType: { type: INTEGER, allowNull: false, defaultValue: 99 },
    docNumber: { type: STRING(20), allowNull: false, defaultValue: '0' },
    recipientName: STRING(160),
    description: STRING(300),
    status: { type: STRING(12), allowNull: false, defaultValue: 'pendiente' },
    cae: STRING(20),
    caeDue: DATEONLY,
    message: TEXT,
    attempts: { type: INTEGER, allowNull: false, defaultValue: 0 },
    lastAttemptAt: DATE,
    ...soft,
  },
  { sequelize, tableName: 'invoices', modelName: 'Invoice' },
);

export class CampUnit extends Model {
  declare id: string;
  declare campId: string;
  declare unitId: string;
  declare unit?: Unit;
}
CampUnit.init({ id, ...ts }, { sequelize, tableName: 'camp_units', modelName: 'CampUnit', paranoid: false });

export class CampEnrollment extends Model {
  declare id: string;
  declare campId: string;
  declare memberId: string | null;
  declare adultId: string | null;
  declare cost: number;
  declare discountPct: number;
  /** Descuento por hermano que le toca (lo calcula la app; el mayor paga entero). */
  declare siblingDiscount: number;
  declare chargeId: string | null;
  declare authorizationPresented: boolean;
  declare authorizationDate: string | null;
  declare dniPresented: boolean;
  declare notes: string | null;
  declare member?: Member | null;
  declare adult?: Adult | null;
  declare charge?: Charge | null;
  declare installmentCharges?: Charge[];
}
CampEnrollment.init(
  {
    id,
    cost: money('cost'),
    discountPct: { type: INTEGER, allowNull: false, defaultValue: 0 },
    siblingDiscount: money('siblingDiscount'),
    authorizationPresented: { type: BOOLEAN, allowNull: false, defaultValue: false },
    authorizationDate: DATEONLY,
    dniPresented: { type: BOOLEAN, allowNull: false, defaultValue: false },
    notes: TEXT,
    ...soft,
  },
  { sequelize, tableName: 'camp_enrollments', modelName: 'CampEnrollment' },
);

export class CampBudgetLine extends Model {
  declare id: string;
  declare campId: string;
  declare rubro: string;
  declare concept: string;
  declare planned: number;
  /** Agrupa las líneas como en una planilla: Cena, Almuerzo, Desayuno… */
  declare section: string | null;
  /** Precio unitario y cantidad: si están los dos, el total previsto es su producto. */
  declare unitPrice: number | null;
  declare quantity: number | null;
  /** Cuánto se calcula por persona (la cantidad salió de multiplicarlo por los participantes). */
  declare perPerson: number | null;
  declare notes: string | null;
  /** Orden dentro del presupuesto (el de carga, o el de la planilla pegada). */
  declare sortOrder: number;
}
/** NUMERIC opcional que se lee como número (o null). */
const optNumber = (field: string, precision: number, scale: number): ModelAttributeColumnOptions => ({
  type: DECIMAL(precision, scale),
  get(this: Model) {
    const v = this.getDataValue(field as never) as unknown;
    return v === null || v === undefined ? null : Number(v);
  },
});
CampBudgetLine.init(
  {
    id,
    rubro: { type: STRING(20), allowNull: false, defaultValue: 'otro' },
    concept: { type: STRING(160), allowNull: false },
    planned: money('planned'),
    section: STRING(60),
    unitPrice: optNumber('unitPrice', 12, 2),
    quantity: optNumber('quantity', 10, 2),
    perPerson: optNumber('perPerson', 8, 2),
    notes: STRING(200),
    sortOrder: { type: INTEGER, allowNull: false, defaultValue: 0 },
    ...soft,
  },
  { sequelize, tableName: 'camp_budget_lines', modelName: 'CampBudgetLine' },
);

export class CampMenuItem extends Model {
  declare id: string;
  declare campId: string;
  declare day: string | null;
  declare meal: string;
  declare dish: string;
  declare notes: string | null;
}
CampMenuItem.init(
  { id, day: DATEONLY, meal: { type: STRING(20), allowNull: false, defaultValue: 'almuerzo' }, dish: { type: STRING(200), allowNull: false }, notes: TEXT, ...soft },
  { sequelize, tableName: 'camp_menu_items', modelName: 'CampMenuItem' },
);

export class CampShoppingItem extends Model {
  declare id: string;
  declare campId: string;
  declare item: string;
  declare quantity: string | null;
  declare bought: boolean;
  declare notes: string | null;
}
CampShoppingItem.init(
  { id, item: { type: STRING(200), allowNull: false }, quantity: STRING(80), bought: { type: BOOLEAN, allowNull: false, defaultValue: false }, notes: TEXT, ...soft },
  { sequelize, tableName: 'camp_shopping_items', modelName: 'CampShoppingItem' },
);

// ======================= RELACIONES =======================
Account.belongsTo(Unit, { as: 'unit', foreignKey: 'unitId' });
Movement.belongsTo(Account, { as: 'account', foreignKey: 'accountId' });
Movement.belongsTo(Category, { as: 'category', foreignKey: 'categoryId' });
Movement.belongsTo(GroupEvent, { as: 'event', foreignKey: 'eventId' });
Movement.belongsTo(Camp, { as: 'camp', foreignKey: 'campId' });
Movement.belongsTo(Payment, { as: 'payment', foreignKey: 'paymentId' });
Movement.belongsTo(User, { as: 'createdBy', foreignKey: 'createdByUserId' });
Movement.belongsTo(Adult, { as: 'paidBy', foreignKey: 'paidByAdultId' });
Movement.belongsTo(Movement, { as: 'donationOf', foreignKey: 'donationOfId' });
Movement.belongsTo(CampBudgetLine, { as: 'budgetLine', foreignKey: 'campBudgetLineId' });
Movement.belongsTo(CashConcept, { as: 'cashConcept', foreignKey: 'cashConceptId' });
CashConcept.belongsTo(Category, { as: 'category', foreignKey: 'categoryId' });
Family.hasMany(FamilyPerson, { as: 'people', foreignKey: 'familyId' });
FamilyPerson.belongsTo(Family, { as: 'family', foreignKey: 'familyId' });
FamilyPerson.belongsTo(Member, { as: 'member', foreignKey: 'memberId' });
FamilyPerson.belongsTo(Adult, { as: 'adult', foreignKey: 'adultId' });
PeriodClose.belongsTo(User, { as: 'closedBy', foreignKey: 'closedByUserId' });
Budget.hasMany(BudgetLine, { as: 'lines', foreignKey: 'budgetId' });
Budget.belongsTo(User, { as: 'approvedBy', foreignKey: 'approvedByUserId' });
BudgetLine.belongsTo(Category, { as: 'category', foreignKey: 'categoryId' });

MemberFeeSetting.belongsTo(Member, { as: 'member', foreignKey: 'memberId' });
Charge.belongsTo(Member, { as: 'member', foreignKey: 'memberId' });
Charge.belongsTo(Camp, { as: 'camp', foreignKey: 'campId' });
Charge.belongsTo(Adult, { as: 'adult', foreignKey: 'adultId' });
Charge.belongsTo(CashConcept, { as: 'cashConcept', foreignKey: 'cashConceptId' });
Payment.belongsTo(Member, { as: 'member', foreignKey: 'memberId' });
Payment.belongsTo(Adult, { as: 'adult', foreignKey: 'adultId' });
Payment.belongsTo(Account, { as: 'account', foreignKey: 'accountId' });
Payment.hasMany(PaymentAllocation, { as: 'allocations', foreignKey: 'paymentId' });
PaymentAllocation.belongsTo(Payment, { as: 'payment', foreignKey: 'paymentId' });
PaymentAllocation.belongsTo(Charge, { as: 'charge', foreignKey: 'chargeId' });

GroupEvent.belongsTo(Adult, { as: 'responsible', foreignKey: 'responsibleAdultId' });
GroupEvent.hasMany(EventTask, { as: 'tasks', foreignKey: 'eventId' });
GroupEvent.hasMany(EventBudgetLine, { as: 'budgetLines', foreignKey: 'eventId' });
EventTask.belongsTo(Adult, { as: 'responsible', foreignKey: 'responsibleAdultId' });

Camp.belongsTo(Unit, { as: 'ownerUnit', foreignKey: 'ownerUnitId' });
Camp.belongsTo(CampSite, { as: 'site', foreignKey: 'campSiteId' });
Camp.belongsTo(Adult, { as: 'responsible', foreignKey: 'responsibleAdultId' });
Camp.belongsTo(User, { as: 'approvedBy', foreignKey: 'approvedByUserId' });
Camp.hasMany(CampUnit, { as: 'campUnits', foreignKey: 'campId' });
Camp.belongsTo(Camp, { as: 'parentCamp', foreignKey: 'parentCampId' });
Camp.hasMany(Camp, { as: 'childCamps', foreignKey: 'parentCampId' });
Camp.hasMany(CampDay, { as: 'days', foreignKey: 'campId' });
Camp.hasMany(CampFeedback, { as: 'feedback', foreignKey: 'campId' });
CampFeedback.belongsTo(Camp, { as: 'camp', foreignKey: 'campId' });
CampFeedback.belongsTo(User, { as: 'author', foreignKey: 'userId' });
Camp.hasMany(CampTruckLine, { as: 'truckLines', foreignKey: 'campId' });
Camp.hasMany(CampTruckCheck, { as: 'truckChecks', foreignKey: 'campId' });
CampTruckCheck.hasMany(CampTruckCount, { as: 'counts', foreignKey: 'checkId' });
CampTruckCheck.belongsTo(User, { as: 'closedBy', foreignKey: 'closedByUserId' });
CampTruckCount.belongsTo(User, { as: 'checkedBy', foreignKey: 'checkedByUserId' });
CampTruckCount.belongsTo(CampTruckLine, { as: 'line', foreignKey: 'lineId' });
AppSetting.belongsTo(User, { as: 'updatedBy', foreignKey: 'updatedByUserId' });
CampUnit.belongsTo(Unit, { as: 'unit', foreignKey: 'unitId' });
Camp.hasMany(CampEnrollment, { as: 'enrollments', foreignKey: 'campId' });
CampEnrollment.belongsTo(Camp, { as: 'camp', foreignKey: 'campId' });
CampEnrollment.belongsTo(Member, { as: 'member', foreignKey: 'memberId' });
CampEnrollment.belongsTo(Adult, { as: 'adult', foreignKey: 'adultId' });
CampEnrollment.belongsTo(Charge, { as: 'charge', foreignKey: 'chargeId' });
// Las cuotas del campamento de cada inscripción
CampEnrollment.hasMany(Charge, { as: 'installmentCharges', foreignKey: 'campEnrollmentId' });
Charge.belongsTo(CampEnrollment, { as: 'campEnrollment', foreignKey: 'campEnrollmentId' });
Camp.hasMany(CampBudgetLine, { as: 'budgetLines', foreignKey: 'campId' });
Camp.hasMany(CampMenuItem, { as: 'menu', foreignKey: 'campId' });
Camp.hasMany(CampShoppingItem, { as: 'shopping', foreignKey: 'campId' });

/** SQL: naturaleza de un movimiento de `transactions` (la anulación de un egreso cuenta como egreso negativo, no como ingreso). */
export const NATURE = `CASE WHEN reverses_id IS NULL THEN kind WHEN kind = 'ingreso' THEN 'egreso' ELSE 'ingreso' END`;
/** SQL: monto con signo según sea movimiento original (+) o anulación (−). Usar junto con NATURE. */
export const SIGNED = `CASE WHEN reverses_id IS NULL THEN amount ELSE -amount END`;

Invoice.belongsTo(Payment, { as: 'payment', foreignKey: 'paymentId' });
Invoice.belongsTo(User, { as: 'createdBy', foreignKey: 'createdByUserId' });
Payment.hasMany(Invoice, { as: 'invoices', foreignKey: 'paymentId' });
Invoice.belongsTo(Invoice, { as: 'cancels', foreignKey: 'cancelsInvoiceId' });
