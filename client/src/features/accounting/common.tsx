import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  CAMP_RUBRO_LABELS,
  CAMP_RUBROS,
  formatMoney,
  REIMBURSEMENT_LABELS,
  MOVEMENT_KIND_LABELS,
  todayIso,
  transactionSchema,
  type TransactionInput,
} from '@shared';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { applyServerErrors } from '../../lib/forms';
import { useToast } from '../../lib/toast';
import { Lock, Pencil, Trash2 } from 'lucide-react';
import { Button, ConfirmButton, Field, Input, Loading, Modal, Select, UnitBadge } from '../../components/ui';
import type { AccountRow, CategoryRow, MovementRow, UnitLite } from './types';
import './accounting.css';

export const useAccounts = (enabled = true) =>
  useQuery({ queryKey: ['acc-accounts'], queryFn: () => api.get<AccountRow[]>('/accounting/accounts'), enabled, staleTime: 30_000 });
export const useCategories = () => useQuery({ queryKey: ['acc-categories'], queryFn: () => api.get<CategoryRow[]>('/accounting/categories'), staleTime: 60_000 });

/** Cuentas agrupadas por dueña: primero las del Grupo y después las de cada unidad. */
export function groupAccounts(accounts: AccountRow[]) {
  const map = new Map<string, { key: string; label: string; unit: UnitLite | null; managers: string[]; accounts: AccountRow[] }>();
  for (const a of accounts) {
    const key = a.unitId ?? 'grupo';
    const g = map.get(key) ?? { key, label: a.unit ? a.unit.name : 'Grupo', unit: a.unit ?? null, managers: a.managers ?? [], accounts: [] };
    g.accounts.push(a);
    map.set(key, g);
  }
  return [...map.values()].sort((x, y) => Number(!!x.unit) - Number(!!y.unit) || (x.unit?.code ?? x.label).localeCompare(y.unit?.code ?? y.label));
}

/** <option> de cuentas; si hay del Grupo y de unidades, separadas por dueña. */
export function AccountOptions({ accounts }: { accounts: AccountRow[] }) {
  const groups = groupAccounts(accounts);
  const opt = (a: AccountRow) => (
    <option key={a.id} value={a.id}>
      {a.name}
    </option>
  );
  if (groups.length < 2) return <>{accounts.map(opt)}</>;
  return (
    <>
      {groups.map((g) => (
        <optgroup key={g.key} label={g.unit ? `Unidad: ${g.label}` : 'Grupo'}>
          {g.accounts.map(opt)}
        </optgroup>
      ))}
    </>
  );
}

/** De quién es la cuenta: el Grupo o la unidad. */
export function AccountOwner({ unit }: { unit?: UnitLite | null }) {
  return unit ? <UnitBadge unit={unit} short /> : <span className="muted">Grupo</span>;
}

/** Monto con signo y color: ingresos en verde, egresos en rojo. */
export function Money({ value, kind, strong }: { value: number; kind?: 'ingreso' | 'egreso'; strong?: boolean }) {
  const cls = kind === 'ingreso' ? 'money-in' : kind === 'egreso' ? 'money-out' : '';
  return (
    <span className={`money ${cls} ${strong ? 'money-strong' : ''}`}>
      {kind === 'egreso' ? '− ' : ''}
      {formatMoney(value)}
    </span>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: 'ok' | 'danger' | 'warn' }) {
  return (
    <div className={`acc-stat ${tone ?? ''}`}>
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

/** Invalida todo lo que depende de los movimientos. */
export function useRefreshTreasury() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['acc-movements', 'acc-summary', 'acc-accounts', 'acc-budget', 'acc-reports', 'event', 'events', 'camp', 'camps', 'fees-member', 'fees-debtors', 'dashboard'].map((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}

/** Adulto que puede haber pagado un gasto de su bolsillo. */
export interface Payer {
  id: string;
  firstName: string;
  lastName: string;
}
/** Línea del presupuesto de un campamento, para enlazarle el gasto. */
export interface BudgetOption {
  id: string;
  concept: string;
  section: string | null;
  planned: number;
  unitPrice: number | null;
  quantity: number | null;
  spent?: number | null;
}
const fmtQty = (n: number | null | undefined) => (n === null || n === undefined ? '' : n.toLocaleString('es-AR', { maximumFractionDigits: 3 }));
const fmtMoney = (n: number) => formatMoney(n).replace(/,00$/, '');

/** Cómo viene una línea del presupuesto: verde (igual o menos), amarillo (hasta 10 % más), rojo (más), gris (sin gastos). */
export function budgetStatus(planned: number, spent: number | null | undefined): 'none' | 'ok' | 'warn' | 'over' {
  if (spent === null || spent === undefined) return 'none';
  if (spent <= planned + 0.004) return 'ok';
  return planned > 0 && spent <= planned * 1.1 + 0.004 ? 'warn' : 'over';
}

/**
 * Alta / edición de un movimiento. Se usa desde Contabilidad y desde Eventos y Campamentos
 * (con el evento o campamento ya elegido). En un gasto se anota quién lo pagó (la cuenta o un educador/a de su
 * bolsillo, y si se le devuelve) y, en un campamento, de qué línea del presupuesto es.
 */
export function MovementDialog({
  movement,
  defaults,
  lockLink,
  payers,
  budgetLines,
  onClose,
}: {
  movement?: MovementRow;
  defaults?: Partial<TransactionInput>;
  /** Evento/campamento fijo (no se puede cambiar desde el diálogo). */
  lockLink?: { label: string };
  /** Quién puede haber pagado de su bolsillo (si no se pasa, todos los adultos en actividad). */
  payers?: Payer[];
  /** Presupuesto del campamento (para enlazar el gasto a una línea). */
  budgetLines?: BudgetOption[];
  onClose: () => void;
}) {
  const toast = useToast();
  const refresh = useRefreshTreasury();
  const { can } = useAuth();
  const accounts = useAccounts();
  const categories = useCategories();
  // Solo las cuentas que puede mover: todas (Grupo) o las de su unidad
  const usable = (accounts.data ?? []).filter((a) => (a.active || a.id === movement?.accountId) && can('accounting', movement ? 'edit' : 'create', a.unitId));
  const form = useForm<TransactionInput>({
    resolver: zodResolver(transactionSchema),
    defaultValues: movement
      ? {
          date: movement.date,
          kind: movement.kind,
          accountId: movement.accountId,
          categoryId: movement.categoryId ?? '',
          amount: movement.amount,
          description: movement.description ?? '',
          receiptUrl: movement.receiptUrl ?? '',
          eventId: movement.eventId ?? '',
          campId: movement.campId ?? '',
          campRubro: (movement.campRubro as TransactionInput['campRubro']) ?? '',
          paidByAdultId: movement.paidByAdultId ?? '',
          reimbursement: movement.reimbursement ?? '',
          campBudgetLineId: movement.campBudgetLineId ?? '',
          quantity: (movement.quantity ?? '') as TransactionInput['quantity'],
          budgetNote: movement.budgetNote ?? '',
        }
      : {
          date: todayIso(),
          kind: 'egreso',
          accountId: '',
          categoryId: '',
          amount: '' as unknown as number,
          description: '',
          receiptUrl: '',
          eventId: '',
          campId: '',
          campRubro: '',
          paidByAdultId: '',
          reimbursement: '',
          campBudgetLineId: '',
          quantity: '' as TransactionInput['quantity'],
          budgetNote: '',
          ...defaults,
        },
  });
  const { register, handleSubmit, watch, setValue, formState, setError } = form;
  const e = formState.errors;
  const kind = watch('kind');
  const campId = watch('campId');
  const paidBy = watch('paidByAdultId');
  const reimbursement = watch('reimbursement');
  const lineId = watch('campBudgetLineId');
  const amountNow = Number(watch('amount')) || 0;
  const boughtNow = Number(watch('quantity')) || 0;
  const line = kind === 'egreso' && campId ? budgetLines?.find((l) => l.id === lineId) : undefined;
  const [allPayers, setAllPayers] = useState<Payer[] | null>(null);
  useEffect(() => {
    if (payers) return;
    api.get<Payer[]>('/accounting/payers').then(setAllPayers).catch(() => setAllPayers([]));
  }, [payers]);
  const payerList = [...(payers ?? allPayers ?? [])];
  if (movement?.paidBy && !payerList.some((p) => p.id === movement.paidBy!.id)) payerList.unshift(movement.paidBy);
  // Desde un campamento ya viene elegida la categoría «Campamentos», y la cuenta si puede usar una sola (menos cosas para completar)
  useEffect(() => {
    if (movement || !categories.data || !campId || form.getValues('categoryId')) return;
    const cat = categories.data.find((x) => x.active && x.kind === kind && x.code === (kind === 'egreso' ? 'campamentos_gasto' : 'campamentos'));
    if (cat) setValue('categoryId', cat.id);
  }, [categories.data, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!movement && usable.length === 1 && !form.getValues('accountId')) setValue('accountId', usable[0].id);
  }, [usable.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Si lo pagó alguien, por defecto hay que devolvérselo
  useEffect(() => {
    if (paidBy && !reimbursement) setValue('reimbursement', 'pendiente');
  }, [paidBy]); // eslint-disable-line react-hooks/exhaustive-deps
  const [events, setEvents] = useState<{ id: string; name: string }[]>([]);
  const [camps, setCamps] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (lockLink) return;
    api.get<{ id: string; name: string }[]>('/events').then(setEvents).catch(() => setEvents([]));
    api.get<{ id: string; name: string }[]>('/camps').then(setCamps).catch(() => setCamps([]));
  }, [lockLink]);
  // Con una sola cuenta posible (por ejemplo, la caja de la unidad), queda elegida
  useEffect(() => {
    if (!movement && usable.length === 1 && !watch('accountId')) setValue('accountId', usable[0].id);
  }, [accounts.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // Si la categoría no corresponde al tipo, se limpia
  useEffect(() => {
    const cat = categories.data?.find((c) => c.id === watch('categoryId'));
    if (cat && cat.kind !== kind) setValue('categoryId', '');
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSubmit = handleSubmit(async (values) => {
    try {
      if (movement) await api.put(`/accounting/movements/${movement.id}`, values);
      else await api.post('/accounting/movements', values);
      toast.ok(movement ? 'Movimiento actualizado' : 'Movimiento registrado');
      await refresh();
      onClose();
    } catch (err) {
      if (!applyServerErrors(err, setError)) toast.error(err);
    }
  });

  const cats = (categories.data ?? []).filter((c) => c.kind === kind && (c.active || c.id === movement?.categoryId));
  // Las listas tienen que estar antes de dibujar el formulario: si no, al editar la cuenta y la categoría
  // aparecen sin elegir (pasaba al abrirlo desde un campamento o un evento, donde todavía no se habían pedido)
  if (!accounts.data || !categories.data) {
    return (
      <Modal title={movement ? 'Editar movimiento' : `Registrar ${kind === 'ingreso' ? 'ingreso' : 'gasto'}`} onClose={onClose}>
        <Loading />
      </Modal>
    );
  }
  return (
    <Modal
      title={movement ? 'Editar movimiento' : `Registrar ${kind === 'ingreso' ? 'ingreso' : 'gasto'}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={formState.isSubmitting} onClick={onSubmit}>
            Guardar
          </Button>
        </>
      }
    >
      <form className="form-grid" onSubmit={onSubmit} noValidate>
        {lockLink ? <div className="alert alert-info full">{lockLink.label}</div> : null}
        <Field label="Tipo" required>
          <Select {...register('kind')}>
            {(['egreso', 'ingreso'] as const).map((k) => (
              <option key={k} value={k}>
                {MOVEMENT_KIND_LABELS[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Fecha" required error={e.date?.message}>
          <Input type="date" {...register('date')} invalid={!!e.date} />
        </Field>
        <Field label="Monto" required error={e.amount?.message}>
          <Input type="number" step="0.01" min="0" inputMode="decimal" {...register('amount')} invalid={!!e.amount} />
        </Field>
        <Field
          label={kind === 'egreso' && paidBy ? 'Cuenta de donde se le devuelve' : 'Cuenta'}
          required
          error={e.accountId?.message}
          hint={kind === 'egreso' && paidBy ? (reimbursement === 'donado' ? 'No sale plata: queda anotado como donación en esta cuenta' : 'Por ejemplo, la caja de la unidad (fondo de rama)') : undefined}
        >
          <Select {...register('accountId')} invalid={!!e.accountId}>
            <option value="">Elegí la cuenta</option>
            <AccountOptions accounts={usable} />
          </Select>
        </Field>
        <Field label="Categoría" required error={e.categoryId?.message} full>
          <Select {...register('categoryId')} invalid={!!e.categoryId}>
            <option value="">Elegí la categoría</option>
            {cats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        {!lockLink ? (
          <>
            <Field label="Evento (opcional)">
              <Select {...register('eventId')}>
                <option value="">—</option>
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Campamento (opcional)">
              <Select {...register('campId')}>
                <option value="">—</option>
                {camps.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        ) : null}
        {kind === 'egreso' ? (
          <>
            <Field label="¿Quién lo pagó?" full error={e.paidByAdultId?.message}>
              <Select {...register('paidByAdultId')} id="mv-paid-by">
                <option value="">Salió de la cuenta (nadie lo puso de su bolsillo)</option>
                {payerList.map((p) => (
                  <option key={p.id} value={p.id}>
                    Lo pagó {p.firstName} {p.lastName} de su bolsillo
                  </option>
                ))}
              </Select>
            </Field>
            {paidBy ? (
              <Field label="¿Se lo devuelven?" full>
                <Select {...register('reimbursement')} id="mv-reimbursement">
                  <option value="pendiente">Sí: {REIMBURSEMENT_LABELS.pendiente.toLowerCase()} de la cuenta elegida</option>
                  <option value="devuelto">{REIMBURSEMENT_LABELS.devuelto}</option>
                  <option value="donado">No: {REIMBURSEMENT_LABELS.donado.toLowerCase()}</option>
                </Select>
              </Field>
            ) : null}
          </>
        ) : null}
        {campId && kind === 'egreso' && budgetLines?.length ? (
          <Field label="¿De qué parte del presupuesto es?" full hint="Así se ve si salió más caro o más barato de lo previsto">
            <Select {...register('campBudgetLineId')} id="mv-budget-line">
              <option value="">No está en el presupuesto</option>
              {[...new Set(budgetLines.map((l) => l.section ?? ''))].map((sec) => (
                <optgroup key={sec || '—'} label={sec || 'Sin sección'}>
                  {budgetLines
                    .filter((l) => (l.section ?? '') === sec)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.concept} · previsto {l.quantity !== null && l.unitPrice !== null ? `${fmtQty(l.quantity)} × ${fmtMoney(l.unitPrice)} = ` : ''}
                        {fmtMoney(l.planned)}
                      </option>
                    ))}
                </optgroup>
              ))}
            </Select>
          </Field>
        ) : null}
        {line ? (
          <>
            <Field label="¿Cuánto compraron?" hint={line.quantity !== null ? `Previsto: ${fmtQty(line.quantity)}` : 'Opcional'} error={e.quantity?.message}>
              <Input type="number" step="0.001" min="0" inputMode="decimal" {...register('quantity')} invalid={!!e.quantity} />
            </Field>
            {(() => {
              const others = (line.spent ?? 0) - (movement && movement.campBudgetLineId === line.id && !movement.voided ? movement.amount : 0);
              const total = Math.round((others + amountNow) * 100) / 100;
              const diff = Math.round((total - line.planned) * 100) / 100;
              const st = budgetStatus(line.planned, amountNow || others ? total : null);
              const unitNow = boughtNow > 0 && amountNow > 0 ? amountNow / boughtNow : null;
              return (
                <div className={`full bud-compare bud-${st}`} id="mv-budget-compare">
                  <div>
                    Previsto {fmtMoney(line.planned)}
                    {others > 0 ? ` · ya se gastaron ${fmtMoney(others)}` : ''}
                    {amountNow ? ` · con este gasto, ${fmtMoney(total)}` : ''}
                  </div>
                  {amountNow ? (
                    <strong>
                      {Math.abs(diff) < 0.005 ? 'Justo lo previsto' : diff < 0 ? `${fmtMoney(-diff)} más barato` : `${fmtMoney(diff)} más caro${line.planned > 0 ? ` (+${Math.round((diff / line.planned) * 100)} %)` : ''}`}
                    </strong>
                  ) : null}
                  {unitNow !== null && line.unitPrice !== null ? (
                    <div className="muted">
                      Precio por unidad: {fmtMoney(Math.round(unitNow * 100) / 100)} (previsto {fmtMoney(line.unitPrice)})
                    </div>
                  ) : null}
                </div>
              );
            })()}
            <Field label="¿Por qué salió distinto? (opcional)" full error={e.budgetNote?.message}>
              <Input {...register('budgetNote')} id="mv-budget-note" placeholder="Ej: subió el precio; se sumaron chicos; sobró de otra compra" />
            </Field>
          </>
        ) : null}
        {campId && kind === 'egreso' && !line ? (
          <Field label="Rubro del campamento">
            <Select {...register('campRubro')}>
              {CAMP_RUBROS.map((r) => (
                <option key={r} value={r}>
                  {CAMP_RUBRO_LABELS[r]}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Descripción" full error={e.description?.message}>
          <Input {...register('description')} placeholder="Ej: compra de leña para el fogón" />
        </Field>
        <Field label="Comprobante (enlace)" full error={e.receiptUrl?.message} hint="Enlace a la foto o PDF del comprobante en el Drive">
          <Input type="url" placeholder="https://drive.google.com/…" {...register('receiptUrl')} invalid={!!e.receiptUrl} />
        </Field>
      </form>
    </Modal>
  );
}

/**
 * Tabla de movimientos (simple) para eventos y campamentos. Con `editLink`, los que se cargaron a mano
 * se corrigen o se borran desde acá (los pagos, las transferencias, los anulados y los de meses cerrados, no).
 */
export function MovementsMini({
  rows,
  editLink,
  payers,
  budgetLines,
}: {
  rows: MovementRow[];
  editLink?: { label: string };
  payers?: Payer[];
  budgetLines?: BudgetOption[];
}) {
  const { can } = useAuth();
  const toast = useToast();
  const refresh = useRefreshTreasury();
  const [editing, setEditing] = useState<MovementRow | null>(null);
  if (!rows.length) return <p className="muted">Todavía no hay movimientos vinculados.</p>;
  const loose = (m: MovementRow) => !!editLink && !m.voided && !m.reversesId && !m.paymentId && !m.transferGroup && !m.donationOfId;
  const owner = (m: MovementRow) => m.account?.unitId ?? null;
  const canEdit = (m: MovementRow) => loose(m) && !m.closed && can('accounting', 'edit', owner(m));
  const canDelete = (m: MovementRow) => loose(m) && !m.closed && can('accounting', 'delete', owner(m));
  const closedLock = (m: MovementRow) => loose(m) && m.closed && can('accounting', 'edit', owner(m));
  const actions = rows.some((m) => canEdit(m) || canDelete(m) || closedLock(m));
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Fecha</th>
            <th>Descripción</th>
            <th className="mv-col">Categoría</th>
            <th className="mv-col">Cuenta</th>
            <th className="num">Monto</th>
            {actions ? <th className="no-print" /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.id} className={m.voided ? 'voided' : ''}>
              <td className="nowrap">{m.date.split('-').reverse().join('/')}</td>
              <td className="desc">
                {/* En el celular la tabla se corre de costado y el lápiz queda afuera: la descripción también abre la edición */}
                {canEdit(m) ? (
                  <button type="button" className="link-btn" onClick={() => setEditing(m)}>
                    {m.description || 'Sin descripción'}
                  </button>
                ) : (
                  m.description ?? '—'
                )}
                {m.campRubro ? <span className="muted"> · {CAMP_RUBRO_LABELS[m.campRubro as keyof typeof CAMP_RUBRO_LABELS] ?? m.campRubro}</span> : null}
                {m.campBudgetLineId && budgetLines ? (
                  <div className="muted mv-sub">Presupuesto: {budgetLines.find((l) => l.id === m.campBudgetLineId)?.concept ?? '—'}{m.quantity ? ` · ${fmtQty(m.quantity)}` : ''}</div>
                ) : null}
                {m.paidBy ? (
                  <div className={`mv-sub mv-paid mv-paid-${m.reimbursement ?? 'pendiente'}`}>
                    Lo pagó {m.paidBy.firstName} {m.paidBy.lastName} ·{' '}
                    {m.reimbursement === 'devuelto' ? 'ya se le devolvió' : m.reimbursement === 'donado' ? 'lo donó' : 'hay que devolvérselo'}
                  </div>
                ) : null}
                {m.budgetNote ? <div className="muted mv-sub">Por qué: {m.budgetNote}</div> : null}
                <div className="muted mv-sub mv-mini">{[m.category?.name, m.account?.name].filter(Boolean).join(' · ')}</div>
              </td>
              <td className="mv-col">{m.category?.name ?? '—'}</td>
              <td className="mv-col">{m.account?.name ?? '—'}</td>
              <td className="num">
                <Money value={m.amount} kind={m.kind} />
              </td>
              {actions ? (
                <td className="num nowrap no-print">
                  {canEdit(m) ? (
                    <Button variant="ghost" size="sm" aria-label="Editar" title="Editar" onClick={() => setEditing(m)}>
                      <Pencil />
                    </Button>
                  ) : null}
                  {canDelete(m) ? (
                    <ConfirmButton
                      variant="ghost"
                      size="sm"
                      title="Eliminar movimiento"
                      message={`¿Eliminar «${m.description || 'sin descripción'}» por ${formatMoney(m.amount)}? Se borra también de Contabilidad.`}
                      confirmLabel="Eliminar"
                      onConfirm={async () => {
                        try {
                          await api.del(`/accounting/movements/${m.id}`);
                          toast.ok('Movimiento eliminado');
                          await refresh();
                        } catch (err) {
                          toast.error(err);
                        }
                      }}
                    >
                      <Trash2 />
                    </ConfirmButton>
                  ) : null}
                  {closedLock(m) ? (
                    <span className="muted" title="El mes está cerrado: se corrige anulándolo desde Contabilidad">
                      <Lock size={14} aria-label="Mes cerrado" />
                    </span>
                  ) : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      {editing ? <MovementDialog movement={editing} lockLink={editLink} payers={payers} budgetLines={budgetLines} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
