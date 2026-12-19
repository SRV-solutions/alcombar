import { Fragment, useMemo, useState } from 'react';
import { ClipboardPaste, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CAMP_RUBRO_LABELS, CAMP_RUBROS, campBudgetLineSchema, formatMoney, parseBudgetSheet, type CampBudgetLineInput, type CampRubro } from '@shared';
import { api } from '../../lib/api';
import { applyServerErrors } from '../../lib/forms';
import { useToast } from '../../lib/toast';
import { Button, Card, ConfirmButton, Empty, Field, Input, Modal, Select, Textarea } from '../../components/ui';
import { budgetStatus, Money } from '../accounting/common';
import type { CampBudgetRow, CampDetail } from './types';

type Refetch = () => unknown;
const SECTIONS = ['Desayuno', 'Almuerzo', 'Merienda', 'Cena', 'Otros'];
const qty = (n: number | null) => (n === null ? '' : n.toLocaleString('es-AR', { maximumFractionDigits: 2 }));
const money = (n: number | null) => (n === null ? '' : formatMoney(n).replace(/,00$/, ''));
/** Cantidad que corresponde a «tanto por persona» (para arriba: no se compra media empanada). */
const forPeople = (perPerson: number, people: number) => Math.ceil(perPerson * people - 1e-9);
/** Lo que se manda al guardar una línea tal como está (para recalcular su cantidad). */
const toInput = (l: CampBudgetRow, patch: Partial<CampBudgetLineInput> = {}): CampBudgetLineInput => ({
  rubro: l.rubro,
  concept: l.concept,
  section: l.section ?? '',
  unitPrice: l.unitPrice ?? '',
  quantity: l.quantity ?? '',
  perPerson: l.perPerson ?? '',
  notes: l.notes ?? '',
  planned: l.planned,
  ...patch,
});

/**
 * Presupuesto detallado, como una planilla de costos: cada línea con su precio unitario y su cantidad (el total se
 * calcula solo), agrupadas por sección (Cena, Almuerzo…) con su subtotal, y el costo por protagonista al pie.
 */
export function CampBudgetCard({ c, refetch, editable }: { c: CampDetail; refetch: Refetch; editable: boolean }) {
  const toast = useToast();
  const [line, setLine] = useState<CampBudgetRow | 'new' | null>(null);
  const [pasting, setPasting] = useState(false);
  const [busy, setBusy] = useState(false);
  const people = c.legajo.length;
  const members = c.legajo.filter((l) => l.kind === 'protagonista').length;
  const lines = c.budgetLines;
  // Secciones en el orden en que aparecen; lo que no tiene sección va junto
  const groups = useMemo(() => {
    const out: { section: string | null; rows: CampBudgetRow[] }[] = [];
    for (const l of lines) {
      let g = out.find((x) => x.section === (l.section ?? null));
      if (!g) out.push((g = { section: l.section ?? null, rows: [] }));
      g.rows.push(l);
    }
    // Lo que no tiene sección va al final
    return [...out.filter((g) => g.section), ...out.filter((g) => !g.section)];
  }, [lines]);
  const sections = [...new Set([...groups.map((g) => g.section).filter((s): s is string => !!s), ...SECTIONS])];
  const total = lines.reduce((s, l) => s + l.planned, 0);
  // Lo gastado en cada línea (gastos enlazados al presupuesto) y cuánto de más o de menos
  const anySpent = lines.some((l) => l.spent !== null && l.spent !== undefined) || (c.unlinkedExpense?.count ?? 0) > 0;
  const spentTotal = lines.reduce((s, l) => s + (l.spent ?? 0), 0);
  const sumSpent = (rows: CampBudgetRow[]) => (rows.some((l) => l.spent !== null && l.spent !== undefined) ? rows.reduce((s, l) => s + (l.spent ?? 0), 0) : null);
  const Diff = ({ planned, spent }: { planned: number; spent: number | null | undefined }) => {
    const st = budgetStatus(planned, spent);
    if (st === 'none') return <span className="bud-chip bud-none">sin gastos</span>;
    const d = Math.round(((spent ?? 0) - planned) * 100) / 100;
    return (
      <span className={`bud-chip bud-${st}`} title={st === 'ok' ? 'Igual o menos que lo previsto' : st === 'warn' ? 'Hasta un 10 % más que lo previsto' : 'Más de un 10 % por encima de lo previsto'}>
        {Math.abs(d) < 0.005 ? 'justo' : d < 0 ? `${money(-d)} menos` : `${money(d)} más`}
      </span>
    );
  };
  // En el celular, lo gastado y el color van debajo del total (no entran las dos columnas)
  const SpentMini = ({ planned, spent }: { planned: number; spent: number | null | undefined }) =>
    spent === null || spent === undefined ? null : (
      <div className="bud-spent-mini">
        <span className="muted">gastado</span> <Money value={spent} />
        <div>
          <Diff planned={planned} spent={spent} />
        </div>
      </div>
    );
  // Líneas calculadas por persona cuya cantidad ya no coincide con los inscriptos de hoy
  const outdated = people ? lines.filter((l) => l.perPerson && forPeople(l.perPerson, people) !== l.quantity) : [];
  const recalc = async () => {
    setBusy(true);
    try {
      for (const l of outdated) await api.put(`/camps/budget/${l.id}`, toInput(l, { quantity: forPeople(l.perPerson!, people) }));
      toast.ok(`Cantidades recalculadas para ${people} personas`);
      await refetch();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const many = groups.length > 1 || !!groups[0]?.section;
  return (
    <Card
      title="Presupuesto detallado"
      actions={
        editable ? (
          <div className="row no-print">
            <Button size="sm" variant="secondary" id="btn-budget-paste" onClick={() => setPasting(true)} title="Pegá las filas copiadas de tu planilla de costos">
              <ClipboardPaste /> Pegar desde una planilla
            </Button>
            <Button size="sm" id="btn-budget-add" onClick={() => setLine('new')}>
              <Plus /> Agregar línea
            </Button>
          </div>
        ) : null
      }
      bodyClass="table-wrap"
    >
      {!lines.length ? (
        <Empty>Sin presupuesto cargado. Agregá las líneas con su precio y cantidad, o pegalas desde tu planilla.</Empty>
      ) : (
        <table className="table bud-table">
          <thead>
            <tr>
              <th>Concepto</th>
              <th className="num bud-col">Precio unitario</th>
              <th className="num bud-col">Cantidad</th>
              <th className="num">Total</th>
              {anySpent ? (
                <>
                  <th className="num bud-spent-col">Gastado</th>
                  <th className="num bud-spent-col">Diferencia</th>
                </>
              ) : null}
              <th className="no-print" />
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.section ?? '—'}>
                {many ? (
                  <tr className="bud-section">
                    <td>{g.section ?? 'Sin sección'}</td>
                    <td className="bud-col" />
                    <td className="bud-col" />
                    <td className="num">
                      <Money value={g.rows.reduce((s, l) => s + l.planned, 0)} />
                      {anySpent ? <SpentMini planned={g.rows.reduce((s, l) => s + l.planned, 0)} spent={sumSpent(g.rows)} /> : null}
                    </td>
                    {anySpent ? (
                      <>
                        <td className="num bud-spent-col">{sumSpent(g.rows) !== null ? <Money value={sumSpent(g.rows)!} /> : null}</td>
                        <td className="num bud-spent-col">{sumSpent(g.rows) !== null ? <Diff planned={g.rows.reduce((s, l) => s + l.planned, 0)} spent={sumSpent(g.rows)} /> : null}</td>
                      </>
                    ) : null}
                    <td className="no-print" />
                  </tr>
                ) : null}
                {g.rows.map((l) => {
                  const today = l.perPerson && people ? forPeople(l.perPerson, people) : null;
                  const noPrice = l.planned === 0;
                  return (
                    <tr key={l.id}>
                      <td>
                        {l.concept}
                        {l.rubro !== 'comida' ? <span className="bud-rubro">{CAMP_RUBRO_LABELS[l.rubro]}</span> : null}
                        {l.unitPrice !== null || l.quantity !== null ? (
                          <div className="muted bud-mini">
                            {money(l.unitPrice) || 'sin precio'} × {qty(l.quantity) || '—'}
                          </div>
                        ) : null}
                        {l.perPerson ? (
                          <div className="muted bud-note">
                            {qty(l.perPerson)} por persona
                            {today !== null && today !== l.quantity ? <span className="bud-warn"> · con los {people} inscriptos de hoy serían {qty(today)}</span> : null}
                          </div>
                        ) : null}
                        {l.notes ? <div className="muted bud-note">{l.notes}</div> : null}
                        {l.bought !== null && l.bought !== undefined ? (
                          <div className="muted bud-note">
                            Se compró {qty(l.bought)}
                            {l.quantity !== null ? ` de ${qty(l.quantity)}` : ''}
                            {l.unitPrice !== null && l.spent && l.bought ? ` · a ${money(Math.round((l.spent / l.bought) * 100) / 100)} c/u (previsto ${money(l.unitPrice)})` : ''}
                          </div>
                        ) : null}
                        {l.reasons?.length ? <div className="bud-note bud-reason">Por qué: {l.reasons.join(' · ')}</div> : null}
                      </td>
                      <td className="num bud-col">{money(l.unitPrice) || <span className="muted">—</span>}</td>
                      <td className="num bud-col">{qty(l.quantity) || <span className="muted">—</span>}</td>
                      <td className="num">
                        {noPrice ? <span className="bud-warn">falta el precio</span> : <Money value={l.planned} />}
                        {anySpent ? <SpentMini planned={l.planned} spent={l.spent} /> : null}
                      </td>
                      {anySpent ? (
                        <>
                          <td className="num bud-spent-col">{l.spent !== null && l.spent !== undefined ? <Money value={l.spent} /> : <span className="muted">—</span>}</td>
                          <td className="num bud-spent-col">
                            <Diff planned={l.planned} spent={l.spent} />
                          </td>
                        </>
                      ) : null}
                      <td className="num nowrap no-print">
                        {editable ? (
                          <>
                            <Button variant="ghost" size="sm" aria-label="Editar" onClick={() => setLine(l)}>
                              <Pencil />
                            </Button>
                            <ConfirmButton
                              variant="ghost"
                              size="sm"
                              title="Eliminar línea"
                              message={`¿Eliminar «${l.concept}»?`}
                              confirmLabel="Eliminar"
                              onConfirm={async () => {
                                try {
                                  await api.del(`/camps/budget/${l.id}`);
                                  await refetch();
                                } catch (e) {
                                  toast.error(e);
                                }
                              }}
                            >
                              <Trash2 />
                            </ConfirmButton>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </Fragment>
            ))}
            <tr className="bud-total">
              <td>
                <strong>Total previsto</strong>
              </td>
              <td className="bud-col" />
              <td className="bud-col" />
              <td className="num">
                <Money value={total} strong />
                {anySpent ? <SpentMini planned={total} spent={spentTotal} /> : null}
              </td>
              {anySpent ? (
                <>
                  <td className="num bud-spent-col">
                    <Money value={spentTotal} strong />
                  </td>
                  <td className="num bud-spent-col">
                    <Diff planned={total} spent={spentTotal} />
                  </td>
                </>
              ) : null}
              <td className="no-print" />
            </tr>
          </tbody>
        </table>
      )}
      {lines.length && anySpent ? (
        <div className="bud-legend">
          <span className="bud-key">
            <span className="bud-chip bud-ok">verde</span> igual o menos de lo previsto
          </span>
          <span className="bud-key">
            <span className="bud-chip bud-warn">amarillo</span> hasta un 10 % más
          </span>
          <span className="bud-key">
            <span className="bud-chip bud-over">rojo</span> más de un 10 % por encima
          </span>
          <span className="bud-key">
            <span className="bud-chip bud-none">gris</span> todavía sin gastos
          </span>
          {c.unlinkedExpense?.count ? (
            <span className="bud-unlinked">
              Además hay {c.unlinkedExpense.count === 1 ? '1 gasto que no está' : `${c.unlinkedExpense.count} gastos que no están`} en el presupuesto: <strong>{money(c.unlinkedExpense.total)}</strong>
            </span>
          ) : null}
        </div>
      ) : null}
      {lines.length ? (
        <div className="bud-foot">
          {members ? (
            <span>
              {c.paidByFund ? 'Lo paga el fondo de programa: equivale a ' : members === 1 ? 'Para el protagonista inscripto: ' : `Entre los ${members} protagonistas inscriptos: `}
              <strong>{money(Math.ceil(total / members))}</strong>
              {c.paidByFund ? ' por protagonista' : members === 1 ? '' : ' cada uno'}
              {c.cost > 0 ? <span className="muted"> (el costo cargado es {money(c.cost)})</span> : null}
            </span>
          ) : (
            <span className="muted">Cuando haya inscriptos, acá sale cuánto es por protagonista.</span>
          )}
          {editable && outdated.length ? (
            <Button size="sm" variant="secondary" loading={busy} onClick={recalc} className="no-print">
              <RefreshCw /> Recalcular {outdated.length === 1 ? 'la cantidad' : `las ${outdated.length} cantidades`} por persona ({people})
            </Button>
          ) : null}
        </div>
      ) : null}
      {line ? <BudgetLineDialog campId={c.id} line={line === 'new' ? undefined : line} people={people} sections={sections} onClose={() => setLine(null)} onSaved={refetch} /> : null}
      {pasting ? <PasteDialog campId={c.id} onClose={() => setPasting(false)} onSaved={refetch} /> : null}
    </Card>
  );
}

const num = (v: unknown) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

function BudgetLineDialog({
  campId,
  line,
  people,
  sections,
  onClose,
  onSaved,
}: {
  campId: string;
  line?: CampBudgetRow;
  /** Inscriptos de hoy (protagonistas y adultos), para calcular por persona. */
  people: number;
  sections: string[];
  onClose: () => void;
  onSaved: Refetch;
}) {
  const toast = useToast();
  type F = CampBudgetLineInput;
  const { register, handleSubmit, formState, setError, watch, setValue } = useForm<F>({
    resolver: zodResolver(campBudgetLineSchema),
    defaultValues: line ? toInput(line) : { rubro: 'comida', concept: '', section: '', unitPrice: '', quantity: '', perPerson: '', notes: '', planned: '' },
  });
  const e = formState.errors;
  const unit = num(watch('unitPrice'));
  const quantity = num(watch('quantity'));
  const perPerson = num(watch('perPerson'));
  const [count, setCount] = useState(String(people || ''));
  const computed = unit !== null && quantity !== null ? Math.round(unit * quantity * 100) / 100 : null;
  const byPerson = perPerson && num(count) ? forPeople(perPerson, num(count)!) : null;
  const onSubmit = handleSubmit(async (v) => {
    try {
      if (line) await api.put(`/camps/budget/${line.id}`, v);
      else await api.post(`/camps/${campId}/budget`, v);
      await onSaved();
      onClose();
    } catch (err) {
      if (!applyServerErrors(err, setError)) toast.error(err);
    }
  });
  return (
    <Modal
      title={line ? 'Editar línea del presupuesto' : 'Nueva línea del presupuesto'}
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
        <Field label="Concepto" required full error={e.concept?.message}>
          <Input {...register('concept')} invalid={!!e.concept} placeholder="Ej: empanadas, micro ida y vuelta" autoFocus />
        </Field>
        <Field label="Sección" hint="Para agrupar: Cena, Almuerzo, Desayuno…" error={e.section?.message}>
          <Input {...register('section')} list="bud-sections" placeholder="Ej: Cena" />
          <datalist id="bud-sections">
            {sections.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </Field>
        <Field label="Rubro" required hint="Para comparar con los gastos reales">
          <Select {...register('rubro')}>
            {CAMP_RUBROS.map((r) => (
              <option key={r} value={r}>
                {CAMP_RUBRO_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Precio unitario" error={e.unitPrice?.message}>
          <Input type="number" step="0.01" min="0" inputMode="decimal" {...register('unitPrice')} invalid={!!e.unitPrice} />
        </Field>
        <Field label="Cantidad" error={e.quantity?.message}>
          <Input type="number" step="0.01" min="0" inputMode="decimal" {...register('quantity')} invalid={!!e.quantity} />
        </Field>
        <div className="full bud-calc">
          <span className="bud-calc-title">Calcular la cantidad por persona</span>
          <div className="row" style={{ gap: 8 }}>
            <Input type="number" step="0.01" min="0" inputMode="decimal" aria-label="Cuánto por persona" placeholder="Ej: 4" {...register('perPerson')} style={{ width: 90 }} />
            <span>por persona ×</span>
            <Input type="number" min="0" inputMode="numeric" aria-label="Personas" value={count} onChange={(ev) => setCount(ev.target.value)} style={{ width: 80 }} />
            <span>personas</span>
            {byPerson !== null ? (
              <Button size="sm" variant="secondary" onClick={() => setValue('quantity', byPerson, { shouldDirty: true })}>
                = {qty(byPerson)} · usar
              </Button>
            ) : null}
          </div>
          <span className="hint">{people ? `Hoy hay ${people} inscriptos entre protagonistas y adultos.` : 'Todavía no hay inscriptos: poné a mano cuántas personas van.'}</span>
        </div>
        {computed !== null ? (
          <Field label="Total" full>
            <div className="bud-computed">
              {money(unit)} × {qty(quantity)} = <strong>{money(computed)}</strong>
            </div>
          </Field>
        ) : (
          <Field label="Monto previsto" full hint="Si no cargás precio y cantidad, poné el monto directo (o dejalo vacío si todavía no lo sabés)." error={e.planned?.message}>
            <Input type="number" step="0.01" min="0" inputMode="decimal" {...register('planned')} invalid={!!e.planned} />
          </Field>
        )}
        <Field label="Nota" full error={e.notes?.message}>
          <Input {...register('notes')} placeholder="Ej: confirmar precio" />
        </Field>
      </form>
    </Modal>
  );
}

/** Pegar las filas copiadas de una planilla: Concepto · Importe unitario · Cantidad · Importe total. */
function PasteDialog({ campId, onClose, onSaved }: { campId: string; onClose: () => void; onSaved: Refetch }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [rubro, setRubro] = useState<CampRubro>('comida');
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => parseBudgetSheet(text), [text]);
  const total = rows.reduce((s, r) => s + r.planned, 0);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ added: number }>(`/camps/${campId}/budget-bulk`, { lines: rows.map((l) => ({ ...l, rubro })) });
      toast.ok(`Se cargaron ${r.added} líneas`);
      await onSaved();
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Pegar desde una planilla"
      wide
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} disabled={!rows.length} onClick={save}>
            Cargar {rows.length || ''} {rows.length === 1 ? 'línea' : 'líneas'}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p style={{ margin: 0 }}>
          En tu planilla, seleccioná las filas (con las columnas <b>Concepto</b>, <b>Importe unitario</b>, <b>Cantidad</b> e <b>Importe total</b>), copiá y pegá acá. Un renglón
          en mayúsculas y sin números (CENA, ALMUERZO…) se toma como el título de una sección.
        </p>
        <Textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={'CENA\nEmpanadas\t1200\t92\t110400\nALMUERZO\nPechuga de pollo 1 kg\t13999\t4\t55996'} aria-label="Filas copiadas de la planilla" autoFocus />
        <Field label="Rubro de estas líneas" hint="Con qué rubro se comparan después contra los gastos reales">
          <Select value={rubro} onChange={(e) => setRubro(e.target.value as CampRubro)}>
            {CAMP_RUBROS.map((r) => (
              <option key={r} value={r}>
                {CAMP_RUBRO_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
        {rows.length ? (
          <div className="table-wrap">
            <table className="table bud-table">
              <thead>
                <tr>
                  <th>Así se van a cargar</th>
                  <th className="num">Precio unitario</th>
                  <th className="num">Cantidad</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      {r.concept}
                      <div className="muted bud-note">{[r.section, r.notes].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="num">{money(r.unitPrice) || <span className="muted">—</span>}</td>
                    <td className="num">{qty(r.quantity) || <span className="muted">—</span>}</td>
                    <td className="num">{r.planned ? money(r.planned) : <span className="bud-warn">falta el precio</span>}</td>
                  </tr>
                ))}
                <tr className="bud-total">
                  <td colSpan={3}>
                    <strong>Total</strong>
                  </td>
                  <td className="num">
                    <strong>{money(total)}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : text.trim() ? (
          <div className="alert alert-warn">No pude leer ninguna fila. Copiá las celdas desde la planilla (no una imagen) y pegá de nuevo.</div>
        ) : null}
      </div>
    </Modal>
  );
}
