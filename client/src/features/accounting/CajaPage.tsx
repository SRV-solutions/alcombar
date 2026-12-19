import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, HandCoins, Minus, Plus, Settings } from 'lucide-react';
import { formatDate, MONTH_NAMES, PAYMENT_METHOD_LABELS, todayIso, type PaymentMethod } from '@shared';
import { api, ApiError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useToast } from '../../lib/toast';
import { Button, Card, Empty, ErrorBox, Field, Input, LinkButton, Loading, Modal, PageHeader, Select } from '../../components/ui';
import { money, useCashConcepts } from './CobrarPage';
import type { CajaView } from './cobros-types';
import './cobros.css';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const monthName = (m: string) => `${cap(MONTH_NAMES[Number(m.slice(5, 7)) - 1])} ${m.slice(0, 4)}`;
const shift = (m: string, d: number) => {
  const dt = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + d, 1));
  return dt.toISOString().slice(0, 7);
};

/** Caja de Secretaría: lo que entra y sale, mes por mes y por concepto (como en el Excel). */
export function CajaPage() {
  const { canAll } = useAuth();
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [entry, setEntry] = useState<'ingreso' | 'egreso' | null>(null);
  const [accounts, setAccounts] = useState(false);
  const q = useQuery({ queryKey: ['cobros', 'caja', month], queryFn: () => api.get<CajaView>(`/cobros/caja${qs({ month })}`) });
  const v = q.data;
  const thisMonth = todayIso().slice(0, 7);
  return (
    <>
      <PageHeader
        title="Caja de Secretaría"
        sub="Lo que entra y sale de la caja del Grupo, mes por mes y por concepto (como en el Excel). Lo que se cobra en «Cobrar» aparece solo."
        actions={
          <>
            {canAll('fees', 'create') ? (
              <LinkButton to="/contabilidad/cobrar" variant="secondary">
                <HandCoins /> Cobrar
              </LinkButton>
            ) : null}
            {canAll('accounting', 'approve') ? (
              <Button variant="ghost" onClick={() => setAccounts(true)} title="En qué cuenta entra la plata según cómo se pagó">
                <Settings /> Cuentas
              </Button>
            ) : null}
          </>
        }
      />
      <div className="caja-month" role="group" aria-label="Mes">
        <Button variant="secondary" onClick={() => setMonth(shift(month, -1))} aria-label="Mes anterior" id="caja-mes-anterior">
          <ChevronLeft />
        </Button>
        <span className="caja-month-name" id="caja-mes">
          {monthName(month)}
        </span>
        <Button variant="secondary" onClick={() => setMonth(shift(month, 1))} aria-label="Mes siguiente" disabled={month >= thisMonth}>
          <ChevronRight />
        </Button>
        {month !== thisMonth ? (
          <Button variant="ghost" size="sm" onClick={() => setMonth(thisMonth)}>
            Volver a este mes
          </Button>
        ) : null}
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error || !v ? (
        <ErrorBox error={q.error} />
      ) : (
        <>
          <div className="caja-stats">
            <div className="caja-stat caja-stat-main">
              <span>Hay en la caja hoy</span>
              <strong id="caja-saldo">{money(v.total)}</strong>
              {v.accounts.length > 1 ? (
                <small className="muted">{v.accounts.map((a) => `${a.name}: ${money(a.balance)}`).join(' · ')}</small>
              ) : null}
            </div>
            <div className="caja-stat">
              <span>Al empezar el mes</span>
              <strong>{money(v.start)}</strong>
            </div>
            <div className="caja-stat">
              <span>Entró en el mes</span>
              <strong className="money-in">{money(v.totals.ingreso)}</strong>
            </div>
            <div className="caja-stat">
              <span>Salió en el mes</span>
              <strong className="money-out">{money(v.totals.egreso)}</strong>
            </div>
          </div>
          {v.canCreate ? (
            <div className="caja-actions">
              <Button className="caja-big" onClick={() => setEntry('ingreso')} id="caja-ingreso">
                <Plus /> Anotar un ingreso
              </Button>
              <Button className="caja-big" variant="secondary" onClick={() => setEntry('egreso')} id="caja-gasto">
                <Minus /> Anotar un gasto
              </Button>
            </div>
          ) : null}
          <Card title={`Por concepto · ${monthName(month)}`} bodyClass="table-wrap">
            {!v.byConcept.length ? (
              <Empty>No hubo movimientos este mes.</Empty>
            ) : (
              <table className="table" id="caja-conceptos">
                <thead>
                  <tr>
                    <th>Código</th>
                    <th>Concepto</th>
                    <th className="num">Entró</th>
                    <th className="num">Salió</th>
                  </tr>
                </thead>
                <tbody>
                  {v.byConcept.map((r) => (
                    <tr key={r.key}>
                      <td className="muted">{r.code ?? '—'}</td>
                      <td>{r.name}</td>
                      <td className="num money-in">{r.ingreso ? money(r.ingreso) : ''}</td>
                      <td className="num money-out">{r.egreso ? money(r.egreso) : ''}</td>
                    </tr>
                  ))}
                  <tr className="caja-total-row">
                    <td />
                    <td>
                      <strong>Total del mes</strong>
                    </td>
                    <td className="num money-in">
                      <strong>{money(v.totals.ingreso)}</strong>
                    </td>
                    <td className="num money-out">
                      <strong>{money(v.totals.egreso)}</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
            )}
          </Card>
          <Card title="Movimientos del mes" bodyClass="table-wrap">
            {!v.movements.length ? (
              <Empty>No hubo movimientos este mes.</Empty>
            ) : (
              <table className="table stack-sm" id="caja-movimientos">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Detalle</th>
                    <th>Cuenta</th>
                    <th className="num">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {v.movements.map((m) => (
                    <tr key={m.id} className={m.voided ? 'voided' : ''}>
                      <td className="nowrap">{formatDate(m.date)}</td>
                      <td>
                        {m.concept ? <span className="muted">{m.concept.code} · </span> : null}
                        {m.description ?? m.concept?.name ?? m.category ?? '—'}
                        {m.payment?.receiptNumber ? (
                          <>
                            {' '}
                            · <Link to={`/contabilidad/recibos/${m.payment.id}`}>ver recibo</Link>
                          </>
                        ) : null}
                      </td>
                      <td>{m.account ?? '—'}</td>
                      <td className={`num nowrap ${m.kind === 'ingreso' ? 'money-in' : 'money-out'}`}>
                        {m.kind === 'ingreso' ? '' : '− '}
                        {money(m.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <p className="muted caja-foot">Para corregir o anular un movimiento, Tesorería lo hace desde Contabilidad.</p>
        </>
      )}
      {entry && v ? <CashEntryDialog kind={entry} methods={v.methods} onClose={() => setEntry(null)} onSaved={(m) => setMonth(m)} /> : null}
      {accounts ? <AccountsDialog onClose={() => setAccounts(false)} /> : null}
    </>
  );
}

const METHOD_KEYS: PaymentMethod[] = ['efectivo', 'transferencia', 'mercadopago'];

function CashEntryDialog({
  kind,
  methods,
  onClose,
  onSaved,
}: {
  kind: 'ingreso' | 'egreso';
  methods: CajaView['methods'];
  onClose: () => void;
  onSaved: (month: string) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const concepts = useCashConcepts();
  const [conceptId, setConceptId] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState<PaymentMethod>('efectivo');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = (concepts.data ?? []).filter((c) => c.kind === kind);
  const value = Number(amount.replace(/\./g, '').replace(',', '.')) || 0;
  const save = async () => {
    if (!conceptId || value <= 0) return setError('Elegí qué es y escribí el monto');
    setBusy(true);
    try {
      await api.post('/cobros/caja', { date, conceptId, amount: value, method, description: description.trim() || null });
      toast.ok(kind === 'ingreso' ? 'Ingreso anotado' : 'Gasto anotado');
      await qc.invalidateQueries({ queryKey: ['cobros', 'caja'] });
      onSaved(date.slice(0, 7));
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo guardar');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={kind === 'ingreso' ? 'Anotar un ingreso' : 'Anotar un gasto'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} onClick={save} id="caja-guardar">
            Guardar
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={kind === 'ingreso' ? '¿Qué entró?' : '¿En qué se gastó?'} full>
          <Select value={conceptId} onChange={(e) => setConceptId(e.target.value)} id="caja-concepto">
            <option value="">Elegí…</option>
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Monto">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Ej: 15000" id="caja-monto" />
        </Field>
        <Field label="Fecha">
          <Input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value || todayIso())} />
        </Field>
        <div className="field full">
          <label>{kind === 'ingreso' ? '¿Cómo entró?' : '¿Cómo se pagó?'}</label>
          <div className="cobro-methods" role="group">
            {METHOD_KEYS.map((m) => (
              <button key={m} type="button" className="cobro-method" aria-pressed={method === m} onClick={() => setMethod(m)}>
                {PAYMENT_METHOD_LABELS[m]}
              </button>
            ))}
          </div>
          {methods[method] ? <span className="hint">Se anota en «{methods[method]!.name}».</span> : null}
        </div>
        <Field label="Detalle (opcional)" full>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={kind === 'ingreso' ? 'Ej: venta de pastelitos' : 'Ej: ferretería, cerradura del depósito'} />
        </Field>
      </div>
      {!list.length && !concepts.isLoading ? <p className="cobro-warn">Todavía no hay conceptos cargados: pedile a Tesorería que cargue el Excel.</p> : null}
      {error ? <p className="cobro-warn">{error}</p> : null}
    </Modal>
  );
}

/** Tesorería: en qué cuenta entra la plata según cómo se pagó. */
function AccountsDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['cobros', 'cuentas'], queryFn: () => api.get<{ map: Record<string, string | null>; accounts: { id: string; name: string }[] }>('/cobros/cuentas') });
  const [map, setMap] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const cur = map ?? Object.fromEntries(Object.entries(q.data?.map ?? {}).map(([k, v]) => [k, v ?? '']));
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/cobros/cuentas', Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, v || null])));
      toast.ok('Guardado');
      await qc.invalidateQueries({ queryKey: ['cobros'] });
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="¿En qué cuenta entra la plata?"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} onClick={save}>
            Guardar
          </Button>
        </>
      }
    >
      {q.isLoading ? (
        <Loading />
      ) : (
        <div className="form-grid">
          {(['efectivo', 'transferencia', 'mercadopago', 'otro'] as PaymentMethod[]).map((m) => (
            <Field key={m} label={PAYMENT_METHOD_LABELS[m]}>
              <Select value={cur[m] ?? ''} onChange={(e) => setMap({ ...cur, [m]: e.target.value })}>
                <option value="">La que corresponda</option>
                {q.data?.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
          ))}
        </div>
      )}
    </Modal>
  );
}
