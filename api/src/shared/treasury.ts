// Etapas 5 y 6: contabilidad, cuotas, eventos y campamentos. Esquemas Zod, catálogos y utilidades compartidas entre API y client.
import { z } from 'zod';
import { optDate, optStr, optUuid, reqDate, reqStr } from './schemas';
import { MIN_SIGNATURE_POINTS, signaturePoints, signatureSchema } from './authorizations';
import { foldMomentTitle, optMomentColor } from './colors';

// ---------------- Catálogos ----------------
export const ACCOUNT_TYPES = ['efectivo', 'banco', 'billetera'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = { efectivo: 'Efectivo', banco: 'Banco', billetera: 'Billetera virtual' };

export const MOVEMENT_KINDS = ['ingreso', 'egreso'] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];
export const MOVEMENT_KIND_LABELS: Record<MovementKind, string> = { ingreso: 'Ingreso', egreso: 'Egreso' };

export const CHARGE_CONCEPTS = ['cuota', 'afiliacion', 'campamento', 'otro'] as const;
export type ChargeConcept = (typeof CHARGE_CONCEPTS)[number];
export const CHARGE_CONCEPT_LABELS: Record<ChargeConcept, string> = {
  cuota: 'Cuota',
  afiliacion: 'Afiliación',
  campamento: 'Campamento',
  otro: 'Otro',
};
/** Categoría contable (código) donde entra el pago de cada concepto. */
export const CHARGE_CONCEPT_CATEGORY: Record<ChargeConcept, string> = {
  cuota: 'cuotas',
  afiliacion: 'afiliaciones',
  campamento: 'campamentos',
  otro: 'otros_ingresos',
};

export const CHARGE_STATUSES = ['pendiente', 'parcial', 'pagado', 'anulado'] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];
export const CHARGE_STATUS_LABELS: Record<ChargeStatus, string> = {
  pendiente: 'Pendiente',
  parcial: 'Pago parcial',
  pagado: 'Pagado',
  anulado: 'Anulado',
};

export const PAYMENT_METHODS = ['efectivo', 'transferencia', 'mercadopago', 'otro'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  mercadopago: 'Mercado Pago',
  otro: 'Otro',
};

export const EVENT_TYPES = ['fogon', 'aniversario', 'recaudacion', 'otro'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE_LABELS: Record<EventType, string> = {
  fogon: 'Fogón',
  aniversario: 'Festival aniversario',
  recaudacion: 'Evento de recaudación',
  otro: 'Otro',
};
export const EVENT_STATUSES = ['planificacion', 'en_curso', 'rendido'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];
export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  planificacion: 'En planificación',
  en_curso: 'En curso',
  rendido: 'Rendido',
};

export const CAMP_TYPES = ['campamento', 'acantonamiento', 'salida'] as const;
export type CampType = (typeof CAMP_TYPES)[number];
export const CAMP_TYPE_LABELS: Record<CampType, string> = {
  campamento: 'Campamento',
  acantonamiento: 'Acantonamiento',
  salida: 'Salida de unidad',
};
export const CAMP_STATUSES = ['borrador', 'aprobado', 'realizado', 'rendido'] as const;
export type CampStatus = (typeof CAMP_STATUSES)[number];
export const CAMP_STATUS_LABELS: Record<CampStatus, string> = {
  borrador: 'Borrador',
  aprobado: 'Aprobado',
  realizado: 'Realizado',
  rendido: 'Rendido',
};
export const CAMP_RUBROS = ['traslado', 'comida', 'predio', 'materiales', 'contingencias', 'otro'] as const;
export type CampRubro = (typeof CAMP_RUBROS)[number];
export const CAMP_RUBRO_LABELS: Record<CampRubro, string> = {
  traslado: 'Traslado',
  comida: 'Comida',
  predio: 'Predio',
  materiales: 'Materiales',
  contingencias: 'Contingencias',
  otro: 'Otro',
};
export const MEALS = ['desayuno', 'almuerzo', 'merienda', 'cena'] as const;
export type Meal = (typeof MEALS)[number];
export const MEAL_LABELS: Record<Meal, string> = { desayuno: 'Desayuno', almuerzo: 'Almuerzo', merienda: 'Merienda', cena: 'Cena' };

export const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// ---------------- Utilidades ----------------
/** Redondeo a centavos. */
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** "$ 12.345,67" */
export function formatMoney(n: number | string | null | undefined): string {
  const v = Number(n ?? 0);
  return v.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Noches de un campamento (fin − inicio). */
export function campNights(start: string, end: string): number {
  const a = new Date(start + 'T00:00:00Z').getTime();
  const b = new Date(end + 'T00:00:00Z').getTime();
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** Gasto que puso un educador/a de su bolsillo: qué pasa con esa plata. */
export const REIMBURSEMENTS = ['pendiente', 'devuelto', 'donado'] as const;
export type Reimbursement = (typeof REIMBURSEMENTS)[number];
export const REIMBURSEMENT_LABELS: Record<Reimbursement, string> = {
  pendiente: 'Hay que devolvérselo',
  devuelto: 'Ya se le devolvió',
  donado: 'No quiere que se lo devuelvan (lo dona)',
};
export const reimburseSchema = z.object({
  adultId: z.string().uuid(),
  campId: optUuid,
  /** true = ya se le devolvió; false = deshacer (vuelve a «hay que devolvérselo»). */
  done: z.boolean().default(true),
  date: optDate,
});

// ---------------- Esquemas ----------------
const amount = z.coerce.number({ invalid_type_error: 'Monto inválido' }).min(0, 'No puede ser negativo').max(99_999_999, 'Monto demasiado grande');
const positiveAmount = z.coerce.number({ invalid_type_error: 'Monto inválido' }).positive('Tiene que ser mayor a 0').max(99_999_999, 'Monto demasiado grande');
const optUrl = z
  .union([z.literal(''), z.string().trim().url('Enlace inválido').max(500)])
  .nullish()
  .transform((v) => (v ? v : null));
const pct = z.coerce.number().int().min(0).max(100);

export const accountSchema = z.object({
  name: reqStr(80),
  type: z.enum(ACCOUNT_TYPES),
  /** Unidad dueña de la cuenta (la caja de la unidad); vacío = cuenta del Grupo. */
  unitId: optUuid,
  holder: optStr(120),
  initialBalance: amount.default(0),
  initialDate: optDate,
  active: z.boolean().default(true),
  notes: optStr(500),
});
export const categorySchema = z.object({
  name: reqStr(80),
  kind: z.enum(MOVEMENT_KINDS),
  active: z.boolean().default(true),
  sortOrder: z.coerce.number().int().default(0),
});
export const transactionSchema = z.object({
  date: reqDate,
  kind: z.enum(MOVEMENT_KINDS),
  accountId: z.string({ required_error: 'Elegí la cuenta' }).uuid('Elegí la cuenta'),
  categoryId: z.string({ required_error: 'Elegí la categoría' }).uuid('Elegí la categoría'),
  amount: positiveAmount,
  description: optStr(300),
  receiptUrl: optUrl,
  eventId: optUuid,
  campId: optUuid,
  campRubro: z
    .union([z.literal(''), z.enum(CAMP_RUBROS)])
    .nullish()
    .transform((v) => (v ? v : null)),
  /** Gasto que pagó un educador/a de su bolsillo (vacío = salió de la cuenta). */
  paidByAdultId: optUuid,
  /** Si lo pagó un educador/a: hay que devolvérselo, ya se le devolvió o lo dona. */
  reimbursement: z
    .union([z.literal(''), z.enum(REIMBURSEMENTS)])
    .nullish()
    .transform((v) => (v ? v : null)),
  /** Gasto de campamento: la línea del presupuesto que cubre. */
  campBudgetLineId: optUuid,
  /** Cuánto se compró (para comparar con la cantidad y el precio previstos). */
  quantity: z
    .union([z.literal(''), z.coerce.number().positive('Tiene que ser mayor a 0').max(9_999_999)])
    .nullish()
    .transform((v) => (v === '' || v === undefined || v === null ? null : v)),
  /** Por qué salió más caro o más barato de lo previsto. */
  budgetNote: optStr(300),
});
export const accountTransferSchema = z.object({
  date: reqDate,
  fromAccountId: z.string().uuid('Elegí la cuenta de origen'),
  toAccountId: z.string().uuid('Elegí la cuenta de destino'),
  amount: positiveAmount,
  description: optStr(300),
});
/** Entregar a una unidad su fondo de programa: una transferencia de una cuenta del Grupo a la caja de la unidad. */
export const programFundDeliverSchema = z.object({
  unitId: z.string().uuid('Elegí la unidad'),
  year: z.coerce.number().int().min(2000).max(2100),
  date: reqDate,
  fromAccountId: z.string().uuid('Elegí de qué cuenta del Grupo sale'),
  toAccountId: z.string().uuid('Elegí la caja de la unidad'),
  amount: positiveAmount,
});
export const voidSchema = z.object({ date: optDate, reason: optStr(300) });
export const periodCloseSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  notes: optStr(500),
});
export const budgetSchema = z.object({
  notes: optStr(1000),
  lines: z.array(z.object({ categoryId: z.string().uuid(), amount, notes: optStr(300) })),
});

export const feePlanSchema = z.object({
  monthlyAmount: amount,
  /** De cada cuota, cuánto va al fondo de programa de la unidad. */
  programShare: amount.default(0),
  months: z.array(z.coerce.number().int().min(1).max(12)).max(12),
  affiliationAmount: amount,
  siblingDiscountPct: pct.default(0),
  /** Descuento por hermano en pesos: el mayor paga completo y cada hermano menor, esto menos. */
  siblingDiscountAmount: amount.default(0),
  dueDay: z.coerce.number().int().min(1).max(28).default(10),
  notes: optStr(500),
});
export const feeSettingSchema = z.object({ discountPct: pct, note: optStr(300) });
export const generateChargesSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12).nullish(),
  concept: z.enum(['cuota', 'afiliacion']),
  unitId: optUuid,
});
export const chargeSchema = z.object({
  concept: z.enum(CHARGE_CONCEPTS),
  period: optStr(7),
  description: optStr(200),
  amount: positiveAmount,
  dueDate: optDate,
});
export const paymentSchema = z.object({
  date: reqDate,
  amount: positiveAmount,
  method: z.enum(PAYMENT_METHODS),
  accountId: z.string({ required_error: 'Elegí la cuenta' }).uuid('Elegí la cuenta'),
  chargeIds: z.array(z.string().uuid()).default([]),
  payerName: optStr(160),
  notes: optStr(500),
});

// ---------------- Cobros de Secretaría ----------------
/** A quién se le cobra: un protagonista (member) o un adulto (adult). */
export const PERSON_KINDS = ['member', 'adult'] as const;
export type PersonKind = (typeof PERSON_KINDS)[number];
const personRef = z.object({ kind: z.enum(PERSON_KINDS), id: z.string().uuid() });
export type PersonRef = z.infer<typeof personRef>;
/** Cobrar: lo que entrega la persona se usa para los cargos elegidos (en ese orden); lo que sobra queda a favor. */
export const cobroSchema = z.object({
  date: reqDate,
  method: z.enum(PAYMENT_METHODS),
  /** Lo que entrega (puede ser 0 si alcanza con el saldo a favor). */
  amount,
  /** Quién paga: a su nombre queda el recibo y lo que sobre. */
  payer: personRef,
  payerName: optStr(160),
  /** DNI de quien paga, para la factura de ARCA (vacío: consumidor final sin identificar). */
  invoiceDni: z
    .string()
    .trim()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => v === '' || (v.length >= 7 && v.length <= 8), 'El DNI tiene 7 u 8 números')
    .nullish(),
  notes: optStr(500),
  chargeIds: z.array(z.string().uuid()).max(300).default([]),
  /** Cosas que se cobran y no estaban cargadas (una remera, la cuota de un mes que no se generó…). */
  extras: z
    .array(
      z.object({
        person: personRef,
        conceptId: z.string({ required_error: 'Elegí qué es' }).uuid('Elegí qué es'),
        description: optStr(200),
        /** Para las cuotas: el mes (AAAA-MM). */
        period: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mes inválido')
          .nullish()
          .transform((v) => v || null),
        amount: positiveAmount,
      }),
    )
    .max(20)
    .default([]),
  useCredit: z.boolean().default(true),
});
export type CobroInput = z.input<typeof cobroSchema>;
/** Cargar algo que una persona debe (sin cobrarlo todavía). */
export const personChargeSchema = z.object({
  person: personRef,
  conceptId: z.string({ required_error: 'Elegí qué es' }).uuid('Elegí qué es'),
  description: optStr(200),
  period: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mes inválido')
    .nullish()
    .transform((v) => v || null),
  amount: positiveAmount,
});
/** Anotar un ingreso o un gasto en la caja (con el concepto del Excel). */
export const cashEntrySchema = z.object({
  date: reqDate,
  conceptId: z.string({ required_error: 'Elegí qué es' }).uuid('Elegí qué es'),
  amount: positiveAmount,
  method: z.enum(PAYMENT_METHODS).default('efectivo'),
  description: optStr(300),
});
export type CashEntryInput = z.input<typeof cashEntrySchema>;
/** Cobrar: si una persona va o no al campamento que se está cobrando en cuotas. */
export const campGoingSchema = z.object({ person: personRef, planId: z.string().uuid(), going: z.boolean() });
/** Sumar a una persona a la familia de otra. */
export const familyLinkSchema = z.object({ to: personRef, person: personRef });
export const familyNameSchema = z.object({ name: reqStr(120) });
/** En qué cuenta entra la plata según cómo se pagó. */
export const cobrosAccountsSchema = z.object({ efectivo: optUuid, transferencia: optUuid, mercadopago: optUuid, otro: optUuid });

export const eventSchema = z.object({
  name: reqStr(160),
  type: z.enum(EVENT_TYPES),
  date: optDate,
  place: optStr(200),
  responsibleAdultId: optUuid,
  status: z.enum(['planificacion', 'en_curso']).default('planificacion'),
  description: optStr(2000),
});
export const eventTaskSchema = z.object({
  kind: z.enum(['tarea', 'compra']).default('tarea'),
  title: reqStr(200),
  responsibleAdultId: optUuid,
  dueDate: optDate,
  done: z.boolean().default(false),
  notes: optStr(500),
});
export const eventBudgetLineSchema = z.object({ concept: reqStr(160), kind: z.enum(MOVEMENT_KINDS), planned: amount });
export const renderSchema = z.object({ resultNotes: optStr(3000), evaluation: optStr(3000) });

export const campSiteSchema = z.object({
  name: reqStr(160),
  location: optStr(200),
  address: optStr(200),
  contact: optStr(200),
  capacity: z.coerce.number().int().min(0).max(100000).nullish().or(z.literal('')).transform((v) => (v === '' || v == null ? null : Number(v))),
  services: optStr(2000),
  link: optUrl,
  notes: optStr(2000),
});
export const campSchema = z
  .object({
    name: reqStr(160),
    type: z.enum(CAMP_TYPES),
    ownerUnitId: optUuid,
    unitIds: z.array(z.string().uuid()).default([]),
    startDate: reqDate,
    endDate: reqDate,
    campSiteId: optUuid,
    place: optStr(200),
    responsibleAdultId: optUuid,
    cost: amount.default(0),
    description: optStr(3000),
    transportCompany: optStr(160),
    transportContact: optStr(160),
    transportSchedule: optStr(200),
    transportNotes: optStr(2000),
    materials: optStr(3000),
    /** Si es el campamento de una unidad dentro del campamento del Grupo (el anual). */
    parentCampId: optUuid,
    /** Lo paga el fondo de programa de la unidad: a los chicos no se les cobra (el costo queda en $ 0). */
    paidByFund: z.boolean().default(false),
  })
  .refine((c) => c.endDate >= c.startDate, { path: ['endDate'], message: 'Tiene que ser igual o posterior al inicio' });
/**
 * Precio y cuotas del campamento (los pone Administración en el campamento del Grupo). Las cuotas son para un chico a
 * precio entero y tienen que sumar ese precio; sin cuotas, se cobra en un solo pago como siempre.
 */
export const campFeePlanSchema = z
  .object({
    cost: amount,
    adultCost: amount.default(0),
    siblingDiscount: amount.default(0),
    installments: z.array(z.object({ dueDate: reqDate, amount: positiveAmount })).max(24, 'Como mucho 24 cuotas').default([]),
  })
  .refine((p) => !p.installments.length || Math.abs(p.installments.reduce((s, i) => s + i.amount, 0) - p.cost) < 0.01, {
    path: ['installments'],
    message: 'Las cuotas tienen que sumar el precio por chico',
  })
  .refine((p) => p.siblingDiscount <= p.cost, { path: ['siblingDiscount'], message: 'No puede ser más que el precio' });
export type CampFeePlanInput = z.input<typeof campFeePlanSchema>;
export const enrollSchema = z.object({
  memberIds: z.array(z.string().uuid()).default([]),
  adultIds: z.array(z.string().uuid()).default([]),
  /** Inscribe a todos los protagonistas activos de las unidades participantes. */
  allFromUnits: z.boolean().default(false),
});
export const enrollmentSchema = z.object({
  cost: amount,
  discountPct: pct,
  authorizationPresented: z.boolean(),
  authorizationDate: optDate,
  dniPresented: z.boolean(),
  notes: optStr(500),
});
/** Número opcional (vacío = sin dato). */
const optNum = (max: number) =>
  z
    .union([z.literal(''), z.coerce.number({ invalid_type_error: 'Número inválido' }).min(0, 'No puede ser negativo').max(max, 'Demasiado grande')])
    .nullish()
    .transform((v) => (v === '' || v == null ? null : Number(v)));
/**
 * Línea del presupuesto. Como en una planilla de costos: con precio unitario y cantidad el total se calcula solo;
 * si falta alguno de los dos, vale el monto que se escriba (o $ 0 si todavía no se sabe).
 */
export const campBudgetLineSchema = z
  .object({
    rubro: z.enum(CAMP_RUBROS),
    concept: reqStr(160),
    section: optStr(60),
    unitPrice: optNum(99_999_999),
    quantity: optNum(999_999),
    perPerson: optNum(9_999),
    notes: optStr(200),
    planned: optNum(99_999_999),
  })
  .transform((l) => ({ ...l, planned: l.unitPrice != null && l.quantity != null ? round2(l.unitPrice * l.quantity) : (l.planned ?? 0) }));
export type CampBudgetLineInput = z.input<typeof campBudgetLineSchema>;
/** Varias líneas de una vez (pegadas desde una planilla). */
export const campBudgetBulkSchema = z.object({ lines: z.array(campBudgetLineSchema).min(1, 'No hay líneas para cargar').max(200, 'Hasta 200 líneas por vez') });

/** «1.200,50», «$ 13.999» o «7.5» → número (null si no es un número). Para lo que se pega desde una planilla. */
export function parseSheetNumber(raw: string | null | undefined): number | null {
  let s = (raw ?? '').replace(/[$\s]/g, '');
  if (!s || !/^-?[\d.,]+$/.test(s)) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
export interface SheetBudgetLine {
  section: string | null;
  concept: string;
  unitPrice: number | null;
  quantity: number | null;
  planned: number;
  notes: string | null;
}
/**
 * Filas pegadas desde una planilla (Concepto · Importe unitario · Cantidad · Importe total · nota) → líneas del
 * presupuesto. Un renglón en mayúsculas y sin números es el título de una sección (CENA, ALMUERZO…).
 */
export function parseBudgetSheet(text: string): SheetBudgetLine[] {
  const out: SheetBudgetLine[] = [];
  let section: string | null = null;
  for (const row of text.split(/\r?\n/)) {
    const cells = (row.includes('\t') ? row.split('\t') : row.split(/\s{2,}|;/)).map((c) => c.trim());
    const concept = cells[0] ?? '';
    if (!concept || /^(concepto|descripci[oó]n|detalle|[ií]tem)$/i.test(concept)) continue;
    const [unitPrice, quantity, total] = [cells[1], cells[2], cells[3]].map(parseSheetNumber);
    const note = cells.slice(4).find((c) => c && parseSheetNumber(c) === null) ?? null;
    // Título de sección: en mayúsculas y sin precio ni cantidad (en la planilla su total puede figurar en 0)
    if (unitPrice === null && quantity === null && !total && /\p{L}/u.test(concept) && concept === concept.toUpperCase()) {
      section = concept.charAt(0) + concept.slice(1).toLowerCase();
      continue;
    }
    out.push({
      section,
      concept: concept.slice(0, 160),
      unitPrice,
      quantity,
      planned: unitPrice !== null && quantity !== null ? round2(unitPrice * quantity) : (total ?? 0),
      notes: note ? note.slice(0, 200) : null,
    });
  }
  return out;
}
export const campMenuSchema = z.object({ day: optDate, meal: z.enum(MEALS), dish: reqStr(200), notes: optStr(500) });
export const campShoppingSchema = z.object({ item: reqStr(200), quantity: optStr(80), bought: z.boolean().default(false), notes: optStr(500) });
export const campRenderSchema = z.object({
  resultNotes: optStr(3000),
  siteRating: z.coerce.number().int().min(1).max(5).nullish().or(z.literal('')).transform((v) => (v === '' || v == null ? null : Number(v))),
  siteReview: optStr(3000),
});

// ---------------- Permiso de Acampe (planilla de Scouts de Argentina) ----------------
const optTime = z
  .union([z.literal(''), z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Hora inválida (HH:MM)')])
  .nullish()
  .transform((v) => (v ? v.padStart(5, '0') : null));
/**
 * Lo que pide el Permiso de Acampe y no sale del resto del campamento. El Grupo, las cantidades por rama, el
 * nombre y el DNI del Jefe/a de Campo salen solos de la app.
 */
export const campPermitSchema = z.object({
  /** Acompañantes (ni protagonistas ni educadores). */
  companions: z
    .union([z.literal(''), z.coerce.number().int('Número entero').min(0).max(999)])
    .nullish()
    .transform((v) => (v === '' || v == null ? null : Number(v))),
  transportCompany: optStr(120),
  transportAddress: optStr(160),
  transportPhone: optStr(80),
  transportLicense: optStr(80),
  placeLocality: optStr(120),
  placeProvince: optStr(80),
  placeAddress: optStr(200),
  placeOwner: optStr(120),
  placeContact: optStr(120),
  placeNearestTown: optStr(120),
  healthName: optStr(160),
  healthAddress: optStr(200),
  healthPhone: optStr(80),
  policeName: optStr(160),
  policeAddress: optStr(200),
  policePhone: optStr(80),
  campPhone: optStr(60),
  vehicle: optStr(80),
  vehiclePlate: optStr(20),
  vehicleBrand: optStr(60),
  vehicleModel: optStr(60),
  departureDate: optDate,
  departureTime: optTime,
  arrivalDate: optDate,
  arrivalTime: optTime,
  directions: optStr(300),
  chiefEmail: optStr(120),
  chiefPhone: optStr(60),
  chiefLevel: optStr(60),
  zoneDirectorName: optStr(120),
  zoneDirectorZone: optStr(20),
  zoneDirectorPhone: optStr(60),
  zoneDirectorMobile: optStr(60),
  zoneDirectorEmail: optStr(120),
  /** Fecha y medio por el que se le avisó: «Mail enviado el 25/7/26». */
  zoneDirectorContact: optStr(160),
  /**
   * Los otros vehículos de apoyo, si va más de uno. El primero va en los casilleros de la planilla; los demás, en
   * una hoja anexa (la planilla de Scouts de Argentina tiene lugar para uno solo).
   */
  moreVehicles: z.array(z.lazy(() => campSupportVehicleSchema)).max(7, 'Hasta 8 vehículos de apoyo').default([]),
});
export type CampPermitInput = z.input<typeof campPermitSchema>;
export type CampPermitValues = z.output<typeof campPermitSchema>;
/** Los datos de texto del permiso (todos menos la lista de los otros vehículos). */
export type CampPermitTextKey = Exclude<keyof CampPermitValues, 'moreVehicles'>;
export const CAMP_PERMIT_KEYS = Object.keys(campPermitSchema.shape).filter((k) => k !== 'moreVehicles') as CampPermitTextKey[];
/** Los datos que son del lugar (se proponen desde el último permiso hecho para el mismo lugar de acampe). */
export const CAMP_PERMIT_PLACE_KEYS = [
  'placeLocality',
  'placeProvince',
  'placeAddress',
  'placeOwner',
  'placeContact',
  'placeNearestTown',
  'healthName',
  'healthAddress',
  'healthPhone',
  'policeName',
  'policeAddress',
  'policePhone',
  'directions',
  'zoneDirectorName',
  'zoneDirectorZone',
  'zoneDirectorPhone',
  'zoneDirectorMobile',
  'zoneDirectorEmail',
] as const satisfies readonly (keyof CampPermitValues)[];

// ---------------- Campamento largo: día modelo y grilla común ----------------
const hhmm = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Hora inválida (HH:MM)').transform((v) => v.padStart(5, '0'));
const optHhmm = z
  .union([z.literal(''), hhmm])
  .nullish()
  .transform((v) => (v ? v : null));
const optMinutes = z
  .union([z.literal(''), z.coerce.number().int('Minutos enteros').min(0).max(7 * 24 * 60, 'Un momento puede durar hasta una semana')])
  .nullish()
  .transform((v) => (v === '' || v == null ? null : Number(v)));

/** Un momento del día modelo: hora, nombre y si va el primer y el último día del campamento. */
export const campModelItemSchema = z.object({
  time: hhmm,
  title: reqStr(120),
  durationMin: optMinutes,
  /** El primer día (el de la salida) va solo si está marcado; el desayuno, por ejemplo, no. */
  firstDay: z.boolean().default(true),
  /** El último día (el de la vuelta) va solo si está marcado. */
  lastDay: z.boolean().default(true),
  /** Color con que se pinta en el cronograma. */
  color: optMomentColor,
});
export const campModelDaySchema = z.object({ items: z.array(campModelItemSchema).max(30) });
export type CampModelItem = z.output<typeof campModelItemSchema>;
export type CampModelDayInput = z.input<typeof campModelDaySchema>;

/** Lo que aprendimos en un campamento: algo que salió bien o algo para mejorar la próxima. */
export const campFeedbackSchema = z.object({
  kind: z.enum(['bien', 'mejorar']),
  text: reqStr(1000),
});
export type CampFeedbackInput = z.input<typeof campFeedbackSchema>;

/** Un vehículo de apoyo, con los datos que pide el Permiso de Acampe. */
export const campSupportVehicleSchema = z.object({
  vehicle: optStr(80),
  vehiclePlate: optStr(20),
  vehicleBrand: optStr(60),
  vehicleModel: optStr(60),
});
export const CAMP_VEHICLE_KEYS = ['vehicle', 'vehiclePlate', 'vehicleBrand', 'vehicleModel'] as const;
export type CampSupportVehicle = z.output<typeof campSupportVehicleSchema>;
/** Si un vehículo tiene algún dato cargado. */
export const hasVehicleData = (v: Partial<Record<(typeof CAMP_VEHICLE_KEYS)[number], string | null | undefined>>) => CAMP_VEHICLE_KEYS.some((k) => !!(v[k] ?? '').toString().trim());
/**
 * Los autos de apoyo del Grupo: los carga Jefatura; los marcados «propuesto» salen solos en cada Permiso de Acampe
 * nuevo (en cada permiso se pueden sacar, cambiar o sumar otros).
 */
export const campSupportCarsSchema = z.object({
  cars: z.array(campSupportVehicleSchema.extend({ proposed: z.boolean().default(true) })).max(8, 'Hasta 8 autos de apoyo'),
});
export type CampSupportCar = z.output<typeof campSupportCarsSchema>['cars'][number];

/** El día modelo de fábrica: el de los campamentos anuales de Tandil 2025 y Villa General Belgrano 2026. */
export const DEFAULT_CAMP_MODEL_DAY: CampModelItem[] = [
  { time: '08:00', title: 'Diana', durationMin: 15, firstDay: false, lastDay: true, color: 'gris' },
  { time: '08:15', title: 'Higienización', durationMin: 15, firstDay: false, lastDay: true, color: 'gris' },
  { time: '08:30', title: 'Izado', durationMin: 30, firstDay: false, lastDay: false, color: 'celeste' },
  { time: '09:00', title: 'Desayuno', durationMin: 30, firstDay: false, lastDay: true, color: 'amarillo' },
  { time: '13:00', title: 'Almuerzo', durationMin: 60, firstDay: true, lastDay: true, color: 'amarillo' },
  { time: '17:00', title: 'Merienda', durationMin: 30, firstDay: true, lastDay: false, color: 'amarillo' },
  { time: '19:00', title: 'Celebración', durationMin: 30, firstDay: true, lastDay: false, color: 'celeste' },
  { time: '19:30', title: 'Arrío', durationMin: 30, firstDay: true, lastDay: false, color: 'celeste' },
  { time: '21:00', title: 'Cena', durationMin: 60, firstDay: true, lastDay: false, color: 'amarillo' },
  { time: '00:00', title: 'Silencio', durationMin: null, firstDay: true, lastDay: false, color: 'gris' },
];

/** Minuto del día para ordenar en un campamento: la madrugada (antes de las 05:00) es el final del día. */
export function campDayMinute(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return (h < 5 ? h + 24 : h) * 60 + m;
}
/** Mismo momento (para no repetir lo que la unidad ya tiene cargado): misma hora y mismo nombre, sin acentos ni mayúsculas. */
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
/** «big» tiene a «small» como palabras enteras: «almuerzo + presentacion» tiene a «almuerzo». */
const hasWords = (big: string, small: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(small)}($|[^\\p{L}\\p{N}])`, 'u').test(big);
export const sameMoment = (a: { time: string | null; title: string | null }, b: { time: string | null; title: string | null }) => {
  if (!a.time || a.time.slice(0, 5) !== (b.time ?? '').slice(0, 5)) return false;
  const x = foldMomentTitle(a.title);
  const y = foldMomentTitle(b.title);
  if (x === y) return true;
  // A la misma hora, un momento que ya incluye al otro lo cubre («DESAYUNO + testimonio» y «Desayuno»)
  return !!x && !!y && (hasWords(x, y) || hasWords(y, x));
};

/**
 * Los momentos del día modelo que van en un día del campamento. El primer día van solo los marcados para el primer
 * día y desde la hora de concentración; el último, solo los marcados para el último y hasta la hora de vuelta.
 */
export function modelDayFor(items: CampModelItem[], o: { first: boolean; last: boolean; startTime?: string | null; endTime?: string | null }): CampModelItem[] {
  return items
    .filter((i) => {
      if (o.first && !i.firstDay) return false;
      if (o.last && !i.lastDay) return false;
      const m = campDayMinute(i.time);
      if (o.first && o.startTime && m < campDayMinute(o.startTime)) return false;
      if (o.last && o.endTime && m > campDayMinute(o.endTime)) return false;
      return true;
    })
    .sort((a, b) => campDayMinute(a.time) - campDayMinute(b.time));
}

/** Un momento de la grilla común del Grupo. */
export const campGridItemSchema = z.object({ time: hhmm, title: reqStr(120), durationMin: optMinutes, color: optMomentColor });
export const campGridDaySchema = z.object({
  date: reqDate,
  serviceUnitIds: z.array(z.string().uuid()).max(20).default([]),
  serviceText: optStr(80),
  theme: optStr(200),
  items: z.array(campGridItemSchema).max(40).default([]),
  notes: optStr(500),
});
export const campGridSchema = z.object({ days: z.array(campGridDaySchema).max(62) });
export type CampGridDayInput = z.input<typeof campGridDaySchema>;
export type CampGridDay = z.output<typeof campGridDaySchema>;
/** Para armar la grilla con el día modelo: hora de concentración del primer día y de vuelta del último. */
export const campGridModelSchema = z.object({ startTime: optHhmm, endTime: optHhmm, overwrite: z.boolean().default(false) });

/** Firma del Jefe/a de Campo: el trazo hecho en el momento o su última firma ya registrada en la app. */
export const campPermitSignSchema = z
  .object({
    signature: signatureSchema.nullish(),
    useSaved: z.boolean().default(false),
  })
  .refine((v) => v.useSaved || signaturePoints(v.signature) >= MIN_SIGNATURE_POINTS, { path: ['signature'], message: 'Falta la firma: firmá con el dedo dentro del recuadro' });

/** Duplicar un campamento: nombre y fechas nuevas, y qué se lleva del original. */
export const campCloneSchema = z
  .object({
    name: reqStr(160),
    startDate: reqDate,
    endDate: reqDate,
    permit: z.boolean().default(true),
    budget: z.boolean().default(true),
    logistics: z.boolean().default(true),
    schedule: z.boolean().default(true),
    /** La grilla común del Grupo (servicios, valor del día y momentos de todos). */
    grid: z.boolean().default(true),
    /** El campamento del Grupo del que cuelga el nuevo (el del año nuevo). */
    parentCampId: optUuid,
  })
  .refine((c) => c.endDate >= c.startDate, { path: ['endDate'], message: 'Tiene que ser igual o posterior al inicio' });
export type CampCloneInput = z.input<typeof campCloneSchema>;

export type AccountInput = z.input<typeof accountSchema>;
export type TransactionInput = z.input<typeof transactionSchema>;
export type FeePlanInput = z.input<typeof feePlanSchema>;
export type PaymentInput = z.input<typeof paymentSchema>;
export type EventInput = z.input<typeof eventSchema>;
export type CampInput = z.input<typeof campSchema>;
export type CampSiteInput = z.input<typeof campSiteSchema>;

// ---- Factura electrónica de ARCA ----
export const ARCA_ENVIRONMENTS = ['homologacion', 'produccion'] as const;
export type ArcaEnvironment = (typeof ARCA_ENVIRONMENTS)[number];
export const ARCA_ENVIRONMENT_LABELS: Record<ArcaEnvironment, string> = { homologacion: 'Prueba (homologación)', produccion: 'Real (producción)' };
/** Datos del Grupo para la Factura C (como figuran en ARCA). */
export const arcaConfigSchema = z.object({
  cuit: z
    .string({ required_error: 'Requerido' })
    .trim()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => v.length === 11, 'El CUIT tiene 11 números'),
  businessName: reqStr(160),
  address: reqStr(200),
  ivaCondition: reqStr(60).default('IVA Exento'),
  iibb: optStr(40),
  activityStart: optDate,
  pointOfSale: z.coerce.number({ invalid_type_error: 'Poné el número' }).int('Tiene que ser un número entero').min(1, 'Desde 1').max(99998, 'Hasta 99998'),
  environment: z.enum(ARCA_ENVIRONMENTS).default('homologacion'),
  enabled: z.boolean().default(false),
});
export type ArcaConfigInput = z.input<typeof arcaConfigSchema>;
export const arcaCertificateSchema = z.object({ environment: z.enum(ARCA_ENVIRONMENTS), pem: z.string().trim().min(100, 'Pegá el certificado completo').max(20000) });
export const arcaEnvSchema = z.object({ environment: z.enum(ARCA_ENVIRONMENTS) });
