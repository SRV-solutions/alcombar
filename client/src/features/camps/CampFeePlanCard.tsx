import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2, Wand2 } from 'lucide-react';
import { formatDate, formatMoney, todayIso } from '@shared';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Button, Card, Field, Input } from '../../components/ui';
import type { CampDetail, CampFeePlan } from './types';

type Row = { key: number; dueDate: string; amount: string };
/** Acepta «7.500», «7500» o «7500,50». */
const num = (s: string) => Number(String(s).trim().replace(/\./g, '').replace(',', '.')) || 0;
const addMonths = (iso: string, k: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + k + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + k, Math.min(d, last))).toISOString().slice(0, 10);
};
let seq = 0;

/**
 * Precio y cuotas del campamento: Administración pone el precio de los chicos y de los adultos, cuánto menos paga cada
 * hermano y en qué cuotas se paga (con su vencimiento). A cada inscripto se le cargan sus cuotas solas.
 */
export function CampFeePlanCard({ c, refetch }: { c: CampDetail; refetch: () => unknown }) {
  const plan = c.feePlan;
  if (plan && !plan.here) return <PlanSummary plan={plan} from />;
  if (!c.canEditFeePlan) return plan ? <PlanSummary plan={plan} /> : null;
  return <PlanEditor c={c} refetch={refetch} />;
}

function PlanSummary({ plan, from }: { plan: CampFeePlan; from?: boolean }) {
  return (
    <Card title="Precio y cuotas del campamento">
      {from ? (
        <p className="muted" style={{ marginTop: 0 }}>
          Los pone Administración en <Link to={`/campamentos/${plan.campId}`}>{plan.name}</Link>; acá se usan los mismos.
        </p>
      ) : null}
      <p className="fee-plan-line">
        Chicos: <strong>{formatMoney(plan.cost)}</strong>
        {plan.adultCost ? (
          <>
            {' '}
            · Adultos: <strong>{formatMoney(plan.adultCost)}</strong>
          </>
        ) : null}
        {plan.siblingDiscount ? (
          <>
            {' '}
            · Hermanos: <strong>{formatMoney(plan.siblingDiscount)} menos</strong> cada uno (el mayor paga entero)
          </>
        ) : null}
      </p>
      <ol className="fee-plan-list">
        {plan.installments.map((i, n) => (
          <li key={n}>
            Cuota {n + 1}: <strong>{formatMoney(i.amount)}</strong>, vence el {formatDate(i.dueDate)}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function PlanEditor({ c, refetch }: { c: CampDetail; refetch: () => unknown }) {
  const toast = useToast();
  const [cost, setCost] = useState(c.cost ? String(c.cost) : '');
  const [adultCost, setAdultCost] = useState(c.adultCost ? String(c.adultCost) : '');
  const [sibling, setSibling] = useState(c.siblingDiscount ? String(c.siblingDiscount) : '');
  const [rows, setRows] = useState<Row[]>(() => (c.installments ?? []).map((i) => ({ key: ++seq, dueDate: i.dueDate, amount: String(i.amount) })));
  // Para armar las cuotas de una: cuántas y cuándo vence la primera (después, una por mes)
  const [count, setCount] = useState(rows.length ? String(rows.length) : '4');
  const [first, setFirst] = useState(rows[0]?.dueDate ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const price = num(cost);
  const sum = Math.round(rows.reduce((s, r) => s + num(r.amount), 0) * 100) / 100;
  const off = Math.round((sum - price) * 100) / 100;
  const enrolled = c.legajo.length + c.childCamps.reduce((s, ch) => s + ch.enrolled.members + ch.enrolled.adults, 0);

  const generate = () => {
    const n = Math.max(1, Math.min(24, Math.round(num(count))));
    if (!price) return setError('Primero poné el precio por chico');
    if (!first) return setError('Elegí cuándo vence la primera cuota');
    // Partes iguales en pesos enteros; la última se lleva lo que sobra
    const part = Math.floor(price / n);
    setRows(Array.from({ length: n }, (_, k) => ({ key: ++seq, dueDate: addMonths(first, k), amount: String(k === n - 1 ? Math.round((price - part * (n - 1)) * 100) / 100 : part) })));
    setError(null);
  };
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = async () => {
    setError(null);
    if (rows.length && Math.abs(off) > 0.009) return setError(`Las cuotas suman ${formatMoney(sum)} y el precio es ${formatMoney(price)}: tienen que dar lo mismo`);
    if (rows.some((r) => !r.dueDate || num(r.amount) <= 0)) return setError('Cada cuota necesita la fecha en que vence y un monto');
    setBusy(true);
    try {
      await api.put(`/camps/${c.id}/fee-plan`, {
        cost: price,
        adultCost: num(adultCost),
        siblingDiscount: num(sibling),
        installments: rows.map((r) => ({ dueDate: r.dueDate, amount: num(r.amount) })),
      });
      toast.ok(enrolled ? 'Listo: se recalcularon las cuotas de los inscriptos' : 'Listo: precio y cuotas guardados');
      await refetch();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo guardar');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Precio y cuotas del campamento" bodyClass="card-body fee-plan">
      <p className="muted" style={{ marginTop: 0 }}>
        Lo pone Administración. A cada chico que va se le cargan las cuotas solas
        {c.childCamps.length ? ' (también a los de los campamentos de cada unidad)' : ''}, y Secretaría las cobra en «Cobrar».
      </p>
      <div className="fee-plan-prices">
        <Field label="Precio por chico ($)">
          <Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} id="fee-plan-cost" />
        </Field>
        <Field label="Precio por adulto ($)" hint="Vacío o 0: los adultos no pagan">
          <Input inputMode="decimal" value={adultCost} onChange={(e) => setAdultCost(e.target.value)} id="fee-plan-adult" />
        </Field>
        <Field label="Hermanos: cuánto menos paga cada uno ($)" hint="El mayor paga entero">
          <Input inputMode="decimal" value={sibling} onChange={(e) => setSibling(e.target.value)} id="fee-plan-sibling" />
        </Field>
      </div>

      <div className="fee-plan-make">
        <Field label="¿En cuántas cuotas?">
          <Input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} id="fee-plan-count" />
        </Field>
        <Field label="La primera vence el">
          <Input type="date" value={first} min={todayIso().slice(0, 4) + '-01-01'} onChange={(e) => setFirst(e.target.value)} id="fee-plan-first" />
        </Field>
        <Button variant="secondary" onClick={generate} id="fee-plan-generate">
          <Wand2 /> Armar las cuotas (una por mes)
        </Button>
      </div>

      {rows.length ? (
        <ol className="fee-plan-rows" id="fee-plan-rows">
          {rows.map((r, n) => (
            <li key={r.key}>
              <span className="fee-plan-n">Cuota {n + 1}</span>
              <label>
                <span>Vence el</span>
                <Input type="date" value={r.dueDate} onChange={(e) => setRow(r.key, { dueDate: e.target.value })} />
              </label>
              <label>
                <span>Monto ($)</span>
                <Input inputMode="decimal" value={r.amount} onChange={(e) => setRow(r.key, { amount: e.target.value })} />
              </label>
              <Button variant="ghost" size="sm" aria-label={`Sacar la cuota ${n + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">Sin cuotas se cobra en un solo pago, como siempre.</p>
      )}
      <div className="row between fee-plan-foot">
        <Button variant="ghost" size="sm" onClick={() => setRows((rs) => [...rs, { key: ++seq, dueDate: rs.length ? addMonths(rs[rs.length - 1].dueDate || todayIso(), 1) : '', amount: '' }])}>
          <Plus /> Agregar una cuota
        </Button>
        {rows.length ? (
          <span className={Math.abs(off) > 0.009 ? 'fee-plan-sum bad' : 'fee-plan-sum ok'} id="fee-plan-sum">
            Las cuotas suman {formatMoney(sum)}
            {Math.abs(off) > 0.009 ? (off > 0 ? ` (sobran ${formatMoney(off)})` : ` (faltan ${formatMoney(-off)})`) : ' ✓'}
          </span>
        ) : null}
      </div>
      {error ? <div className="alert alert-error">{error}</div> : null}
      <div className="row">
        <Button onClick={save} loading={busy} id="fee-plan-save">
          Guardar precio y cuotas
        </Button>
        {enrolled ? <span className="muted">Se recalculan las cuotas de los inscriptos (lo que ya pagaron no se toca).</span> : null}
      </div>
    </Card>
  );
}
