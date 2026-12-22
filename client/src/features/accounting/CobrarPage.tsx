import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Banknote, CheckCircle2, Landmark, Plus, Printer, Search, Smartphone, Tent, Trash2, UserPlus, Users, Wallet } from 'lucide-react';
import { formatDate, formatMoney, MONTH_NAMES, PAYMENT_METHOD_LABELS, todayIso, type PaymentMethod, type PersonKind } from '@shared';
import { api, ApiError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, ConfirmButton, ErrorBox, Field, Input, LinkButton, Loading, Modal, PageHeader, Select, UnitBadge } from '../../components/ui';
import type { CashConceptRow, CobroHit, CobroInicio, CobroResult, FamilyCamp, FamilyCharge, FamilyView } from './cobros-types';
import { InvoiceStatus } from './Invoices';
import type { InvoiceBrief } from './types';
import './cobros.css';

/** Plata sin centavos cuando no hacen falta: $ 7.500 */
export const money = (n: number) => formatMoney(n).replace(/,00$/, '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const monthLabel = (period: string) => `${cap(MONTH_NAMES[Number(period.slice(5, 7)) - 1])} ${period.slice(0, 4)}`;
/** «Cuota 2026-05» → «Cuota Mayo 2026» (si el texto no dice el mes con letras). */
const chargeText = (c: { label: string; concept: string; period: string | null }) =>
  c.concept === 'cuota' && c.period && /^\d{4}-\d{2}$/.test(c.period) && !MONTH_NAMES.some((m) => c.label.toLowerCase().includes(m)) ? `Cuota ${monthLabel(c.period)}` : c.label;
const METHODS: { key: PaymentMethod; label: string; icon: JSX.Element }[] = [
  { key: 'efectivo', label: 'Efectivo', icon: <Banknote /> },
  { key: 'transferencia', label: 'Transferencia', icon: <Landmark /> },
  { key: 'mercadopago', label: 'Mercado Pago', icon: <Smartphone /> },
];

export const useCashConcepts = () => useQuery({ queryKey: ['cobros', 'conceptos'], queryFn: () => api.get<CashConceptRow[]>('/cobros/conceptos'), staleTime: 60_000 });
const useInicio = () => useQuery({ queryKey: ['cobros', 'inicio'], queryFn: () => api.get<CobroInicio>('/cobros/inicio'), refetchInterval: 60_000 });

/**
 * Cobrar (Secretaría): pensado para que sea lo más simple posible.
 *  1) Buscar a la persona por nombre o DNI.  2) Marcar lo que paga (de toda la familia).  3) Cobrar: sale el recibo.
 */
export function CobrarPage() {
  const { kind, id } = useParams();
  const navigate = useNavigate();
  const inicio = useInicio();
  const person = kind && id && (kind === 'member' || kind === 'adult') ? { kind: kind as PersonKind, id } : null;
  return (
    <>
      <PageHeader
        title="Cobrar"
        sub="Buscá a la persona, marcá lo que paga y cobrá. El recibo sale solo, con su número."
        actions={
          <LinkButton to="/contabilidad/caja" variant="secondary">
            <Wallet /> Caja de Secretaría
          </LinkButton>
        }
      />
      <TodayStrip inicio={inicio.data} />
      {person ? (
        <FamilyPanel key={`${person.kind}:${person.id}`} person={person} plan={inicio.data?.plan ?? null} onBack={() => navigate('/contabilidad/cobrar')} />
      ) : (
        <Card>
          <h2 className="cobro-step">
            <span className="cobro-step-n">1</span> ¿A quién le cobrás?
          </h2>
          <PersonSearch autoFocus onPick={(h) => navigate(`/contabilidad/cobrar/${h.kind}/${h.id}`)} />
        </Card>
      )}
    </>
  );
}

function TodayStrip({ inicio }: { inicio: CobroInicio | undefined }) {
  if (!inicio) return null;
  const m = inicio.monthStatus;
  return (
    <div className="cobro-today">
      <span>
        Hoy: <strong>{inicio.today.receipts === 1 ? '1 recibo' : `${inicio.today.receipts} recibos`}</strong> · <strong>{money(inicio.today.total)}</strong>
      </span>
      {m && !m.generated ? (
        <span className="cobro-warn">
          Todavía no se generó la cuota de {m.label}.{' '}
          {m.canGenerate ? <Link to="/contabilidad/cuotas">Generarla en Cuotas y pagos</Link> : 'Avisale a Tesorería.'}
        </span>
      ) : null}
    </div>
  );
}

/** Buscador grande: nombre, apellido o DNI (chicos y adultos). */
export function PersonSearch({ onPick, autoFocus, exclude }: { onPick: (h: CobroHit) => void; autoFocus?: boolean; exclude?: string[] }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const res = useQuery({ queryKey: ['cobros', 'buscar', q], queryFn: () => api.get<CobroHit[]>(`/cobros/buscar${qs({ q })}`), enabled: q.length >= 2 });
  const hits = (res.data ?? []).filter((h) => !exclude?.includes(`${h.kind}:${h.id}`));
  return (
    <div className="cobro-search">
      <div className="cobro-search-box">
        <Search />
        <input
          autoFocus={autoFocus}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Escribí el nombre, el apellido o el DNI"
          aria-label="Buscar persona"
          id="cobro-buscar"
          autoComplete="off"
        />
      </div>
      {q.length < 2 ? (
        <p className="muted cobro-hint">Con dos letras alcanza. Sirve para chicos y adultos.</p>
      ) : res.isLoading ? (
        <Loading />
      ) : !hits.length ? (
        <p className="muted cobro-hint">No encontré a nadie con «{q}». Probá solo con el apellido o con el DNI.</p>
      ) : (
        <ul className="cobro-hits" id="cobro-resultados">
          {hits.map((h) => (
            <li key={`${h.kind}:${h.id}`}>
              <button type="button" className="cobro-hit" onClick={() => onPick(h)}>
                <span className="cobro-hit-name">
                  {h.lastName}, {h.firstName}
                  {!h.active ? <Badge tone="neutral">De baja</Badge> : null}
                </span>
                <span className="cobro-hit-meta">
                  {h.unit ? <UnitBadge unit={h.unit} short /> : <span>{h.kind === 'adult' ? 'Adulto/a' : 'Sin unidad'}</span>}
                  {h.dniEnd ? <span className="muted">DNI …{h.dniEnd}</span> : null}
                  {h.family ? (
                    <span className="muted">
                      <Users size={14} /> {h.family.name}
                    </span>
                  ) : null}
                </span>
                <span className={`cobro-hit-owed ${h.owed > 0 ? 'debe' : 'aldia'}`}>{h.owed > 0 ? `Debe ${money(h.owed)}` : 'Al día'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Extra {
  key: string;
  person: { kind: PersonKind; id: string };
  who: string;
  conceptId: string;
  label: string;
  period: string | null;
  amount: number;
  description: string | null;
}

/** La familia de la persona: lo que debe cada uno, el saldo a favor, cobrar y los últimos recibos. */
function FamilyPanel({ person, plan, onBack }: { person: { kind: PersonKind; id: string }; plan: CobroInicio['plan']; onBack: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { canAll } = useAuth();
  const q = useQuery({ queryKey: ['cobros', 'persona', person.kind, person.id], queryFn: () => api.get<FamilyView>(`/cobros/persona/${person.kind}/${person.id}`) });
  const [selected, setSelected] = useState<string[]>([]);
  const [extras, setExtras] = useState<Extra[]>([]);
  const [useCredit, setUseCredit] = useState(true);
  const [given, setGiven] = useState<string | null>(null);
  const [method, setMethod] = useState<PaymentMethod>('efectivo');
  const [date, setDate] = useState(todayIso());
  const [payerName, setPayerName] = useState<string | null>(null);
  const [invoiceDni, setInvoiceDni] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<(CobroResult & { amount: number; method: PaymentMethod }) | null>(null);
  const [adding, setAdding] = useState(false);
  const [joining, setJoining] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const v = q.data;
  const allCharges = useMemo(() => (v ? v.people.flatMap((p) => p.charges.map((c) => ({ ...c, who: p }))) : []), [v]);
  const picked = allCharges.filter((c) => selected.includes(c.id));
  const total = Math.round((picked.reduce((s, c) => s + c.owed, 0) + extras.reduce((s, x) => s + x.amount, 0)) * 100) / 100;
  const credit = v?.credit ?? 0;
  const creditUse = useCredit ? Math.min(credit, total) : 0;
  const toPay = Math.round((total - creditUse) * 100) / 100;
  const givenNum = given === null ? toPay : Number(given.replace(/\./g, '').replace(',', '.')) || 0;
  const diff = Math.round((givenNum - toPay) * 100) / 100;
  // Factura C de ARCA: las cuotas mensuales que se pagan por transferencia o Mercado Pago
  const cuotasPicked = Math.round((picked.filter((c) => c.concept === 'cuota' && !c.campInstallment).reduce((s, c) => s + c.owed, 0) + extras.filter((x) => x.period).reduce((s, x) => s + x.amount, 0)) * 100) / 100;
  const invoicing = !!v?.invoicing && (method === 'transferencia' || method === 'mercadopago') && cuotasPicked > 0 && givenNum > 0;
  const dniValue = (invoiceDni ?? v?.invoicing?.lastDni ?? '').replace(/\D/g, '');

  if (q.isLoading) return <Loading />;
  if (q.error || !v) return <ErrorBox error={q.error} />;
  const main = v.people[0];
  const many = v.people.length > 1;
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const markAll = (ids: string[]) => setSelected((s) => [...new Set([...s, ...ids])]);
  const reload = async () => {
    await Promise.all([q.refetch(), qc.invalidateQueries({ queryKey: ['cobros', 'inicio'] }), qc.invalidateQueries({ queryKey: ['cobros', 'buscar'] })]);
  };

  const cobrar = async () => {
    setBusy(true);
    try {
      // Lo más viejo primero (si entrega menos, se paga primero lo que venció antes)
      const ids = [...picked].sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || (a.period ?? '').localeCompare(b.period ?? '')).map((c) => c.id);
      const r = await api.post<CobroResult>('/cobros/pagar', {
        date,
        method,
        amount: givenNum,
        payer: { kind: main.kind, id: main.id },
        payerName: payerName ?? v.payerName,
        invoiceDni: invoicing ? dniValue : null,
        chargeIds: ids,
        extras: extras.map((x) => ({ person: x.person, conceptId: x.conceptId, period: x.period, amount: x.amount, description: x.description })),
        useCredit,
      });
      setDone({ ...r, amount: givenNum, method });
      setInvoiceDni(null);
      setSelected([]);
      setExtras([]);
      setGiven(null);
      setConfirming(false);
      toast.ok(r.receiptNumber ? `Listo: recibo ${r.receiptNumber}` : 'Listo: se usó el saldo a favor');
      await reload();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      toast.error(e);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  const anular = async (c: FamilyCharge) => {
    try {
      await api.post(`/cobros/cargos/${c.id}/anular`, {});
      toast.ok(`Se sacó «${chargeText(c)}»`);
      setSelected((s) => s.filter((x) => x !== c.id));
      await reload();
    } catch (e) {
      toast.error(e);
    }
  };
  // Campamento en cuotas: va o no va (es la misma lista que ven los educadores en el campamento)
  const setGoing = async (p: { kind: PersonKind; id: string; firstName: string }, cp: FamilyCamp, going: boolean) => {
    try {
      await api.post('/cobros/campamento', { person: { kind: p.kind, id: p.id }, planId: cp.planId, going });
      toast.ok(going ? `${p.firstName} va a ${cp.name}: se le cargaron las cuotas` : `${p.firstName} no va a ${cp.name}`);
      await reload();
    } catch (e) {
      toast.error(e);
    }
  };
  const sacar = async (p: { kind: PersonKind; id: string; firstName: string }) => {
    try {
      await api.post('/cobros/familias/sacar', { kind: p.kind, id: p.id });
      toast.ok(`${p.firstName} ya no está en esta familia`);
      await reload();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="cobro-family" id="cobro-familia">
      <div className="row cobro-back no-print">
        <Button variant="secondary" onClick={onBack} id="cobro-otra-persona">
          <ArrowLeft /> Buscar a otra persona
        </Button>
      </div>

      {done ? (
        <div className="cobro-done" id="cobro-listo" role="status">
          <CheckCircle2 className="cobro-done-icon" />
          <div className="cobro-done-text">
            {done.receiptNumber ? (
              <>
                <div className="cobro-done-title">
                  ¡Listo! Recibo <strong>{done.receiptNumber}</strong>
                </div>
                <div>
                  Se cobraron <strong>{money(done.amount)}</strong> ({PAYMENT_METHOD_LABELS[done.method]}){done.creditUsed ? ` y se usaron ${money(done.creditUsed)} del saldo a favor` : ''}.
                </div>
              </>
            ) : (
              <div className="cobro-done-title">¡Listo! Se pagó con el saldo a favor ({money(done.creditUsed)}).</div>
            )}
            {done.left > 0 ? <div>Quedaron {money(done.left)} a favor para el próximo pago.</div> : null}
            {done.stillOwed > 0 ? <div className="cobro-warn">De lo marcado todavía quedan {money(done.stillOwed)} por pagar.</div> : null}
            {done.invoice ? (
              <InvoiceStatus
                invoices={[done.invoice]}
                canRetry
                onChanged={async () => {
                  const inv = await api.get<InvoiceBrief>(`/arca/invoices/${done.invoice!.id}`);
                  setDone((d) => (d ? { ...d, invoice: { ...d.invoice!, ...inv } } : d));
                }}
              />
            ) : null}
          </div>
          <div className="cobro-done-actions">
            {done.paymentId ? (
              <LinkButton to={`/contabilidad/recibos/${done.paymentId}`}>
                <Printer /> Ver e imprimir el recibo
              </LinkButton>
            ) : null}
            <Button variant="secondary" onClick={onBack}>
              Cobrar a otra persona
            </Button>
          </div>
        </div>
      ) : null}

      <div className="cobro-grid">
        <div className="cobro-left">
          <Card
            title={
              <span className="cobro-family-title">
                {v.family ? v.family.name : `${main.lastName}, ${main.firstName}`}
                {v.family ? <span className="muted cobro-family-sub">{v.people.length} personas</span> : null}
              </span>
            }
            actions={
              <div className="row no-print">
                <Button size="sm" variant="secondary" onClick={() => setJoining(true)} id="cobro-sumar-familia" title="Hermanos o familiares que pagan juntos">
                  <UserPlus /> Sumar un familiar
                </Button>
                {v.family ? (
                  <Button size="sm" variant="ghost" onClick={() => setRenaming(true)}>
                    Cambiar nombre
                  </Button>
                ) : null}
              </div>
            }
          >
            <h2 className="cobro-step">
              <span className="cobro-step-n">2</span> Marcá lo que paga
            </h2>
            {v.credit > 0 ? (
              <div className="cobro-credit" id="cobro-saldo-a-favor">
                Tiene <strong>{money(v.credit)}</strong> a favor de pagos anteriores: se usa solo al cobrar.
                <ul className="cobro-credit-from">
                  {v.credits.map((c) => (
                    <li key={c.paymentId}>
                      {money(c.rest)} que sobraron el <strong>{formatDate(c.date)}</strong>
                      {c.receiptNumber ? (
                        <>
                          {' '}
                          en el recibo <Link to={`/contabilidad/recibos/${c.paymentId}`}>{c.receiptNumber}</Link>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {v.people.map((p, i) => {
              // «Marcar todo» no marca las cuotas del campamento que vencen más adelante
              const monthEnd = `${todayIso().slice(0, 7)}-31`;
              const dueNow = p.charges.filter((c) => !c.campInstallment || !c.dueDate || c.dueDate <= monthEnd);
              const owedIds = dueNow.map((c) => c.id);
              const later = p.charges.length - dueNow.length;
              const owedTotal = p.charges.reduce((s, c) => s + c.owed, 0);
              return (
                <section key={`${p.kind}:${p.id}`} className="cobro-person">
                  <header className="cobro-person-head">
                    <div>
                      <div className="cobro-person-name">
                        {p.firstName} {p.lastName}
                        {!p.active ? <Badge tone="neutral">De baja</Badge> : null}
                      </div>
                      <div className="muted">
                        {p.unit ? p.unit.name : p.kind === 'adult' ? 'Adulto/a' : 'Sin unidad'}
                        {owedTotal > 0 ? ` · debe ${money(owedTotal)}` : ' · al día'}
                      </div>
                    </div>
                    <div className="row no-print">
                      {owedIds.length > 1 ? (
                        <Button size="sm" variant="secondary" onClick={() => markAll(owedIds)} title={later ? 'Las cuotas del campamento que vencen más adelante se marcan a mano' : undefined}>
                          {later ? 'Marcar lo que ya vence' : 'Marcar todo'}
                        </Button>
                      ) : null}
                      {many && i > 0 ? (
                        <ConfirmButton
                          size="sm"
                          variant="ghost"
                          title="Sacar de la familia"
                          message={`¿Sacar a ${p.firstName} de esta familia? Sus deudas no se tocan; solo deja de aparecer acá.`}
                          confirmLabel="Sí, sacar"
                          onConfirm={() => sacar(p)}
                        >
                          Sacar de la familia
                        </ConfirmButton>
                      ) : null}
                    </div>
                  </header>
                  {p.camps.map((cp) => (
                    <div key={cp.planId} className="cobro-camp" id={`cobro-camp-${p.id}`}>
                      <span className="cobro-camp-name">
                        <Tent /> ¿Va a {cp.name}?
                      </span>
                      <div className="cobro-camp-switch" role="group" aria-label={`¿${p.firstName} va a ${cp.name}?`}>
                        <button type="button" className={cp.going ? 'on' : ''} aria-pressed={cp.going} onClick={() => (cp.going ? undefined : void setGoing(p, cp, true))}>
                          Va
                        </button>
                        {cp.going ? (
                          <span className="cobro-camp-no">
                            <ConfirmButton
                              variant="ghost"
                              title={`${p.firstName} no va`}
                              message={`¿${p.firstName} no va a ${cp.name}? Se le sacan las cuotas del campamento que no pagó.`}
                              confirmLabel="No va"
                              onConfirm={() => setGoing(p, cp, false)}
                            >
                              No va
                            </ConfirmButton>
                          </span>
                        ) : (
                          <button type="button" className="on off" aria-pressed>
                            No va
                          </button>
                        )}
                      </div>
                      {cp.going && cp.total > 0 ? (
                        <span className="muted cobro-camp-sum">
                          Paga {money(cp.total)} en cuotas{cp.paid > 0 ? ` · ya pagó ${money(cp.paid)}` : ''}
                        </span>
                      ) : null}
                    </div>
                  ))}
                  {p.charges.length ? (
                    <ul className="cobro-charges">
                      {p.charges.map((c) => (
                        <li key={c.id} className={selected.includes(c.id) ? 'on' : ''}>
                          <label className="cobro-charge">
                            <input type="checkbox" checked={selected.includes(c.id)} onChange={() => toggle(c.id)} />
                            <span className="cobro-charge-label">
                              {chargeText(c)}
                              {c.overdue ? (
                                <span className="cobro-overdue">vencida</span>
                              ) : c.campInstallment && c.dueDate ? (
                                <span className="muted cobro-due"> · vence el {formatDate(c.dueDate)}</span>
                              ) : null}
                              {c.paid > 0 ? <span className="muted cobro-partial"> · pagó {money(c.paid)} de {money(c.amount)}</span> : null}
                            </span>
                            <span className="cobro-charge-amount">{money(c.owed)}</span>
                          </label>
                          {c.paid === 0 && !c.campInstallment ? (
                            <ConfirmButton
                              size="sm"
                              variant="ghost"
                              title="Sacar: se cargó por error"
                              message={`¿Sacar «${chargeText(c)}» de ${p.firstName}? Es para cuando se cargó por error.`}
                              confirmLabel="Sí, sacar"
                              onConfirm={() => anular(c)}
                            >
                              <Trash2 />
                            </ConfirmButton>
                          ) : (
                            <span />
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted cobro-none">No debe nada.</p>
                  )}
                </section>
              );
            })}
            {extras.length ? (
              <section className="cobro-person">
                <header className="cobro-person-head">
                  <div className="cobro-person-name">Además, cobrar</div>
                </header>
                <ul className="cobro-charges">
                  {extras.map((x) => (
                    <li key={x.key} className="on">
                      <span className="cobro-charge">
                        <CheckCircle2 className="cobro-extra-ok" />
                        <span className="cobro-charge-label">
                          {x.label}
                          {x.period ? ` ${monthLabel(x.period)}` : ''}
                          {many ? <span className="muted"> · {x.who}</span> : null}
                        </span>
                        <span className="cobro-charge-amount">{money(x.amount)}</span>
                      </span>
                      <Button size="sm" variant="ghost" aria-label="Quitar" onClick={() => setExtras((e) => e.filter((y) => y.key !== x.key))}>
                        <Trash2 />
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <div className="cobro-add no-print">
              <Button variant="secondary" onClick={() => setAdding(true)} id="cobro-agregar">
                <Plus /> Paga algo que no está en la lista
              </Button>
            </div>
          </Card>

          {v.payments.length ? (
            <Card title="Últimos recibos de la familia">
              <ul className="cobro-receipts">
                {v.payments.map((p) => (
                  <li key={p.id} className={p.voided ? 'voided' : ''}>
                    <div className="cobro-receipt-head">
                      <span>{formatDate(p.date)}</span>
                      {p.receiptNumber ? <Link to={`/contabilidad/recibos/${p.id}`}>{p.receiptNumber}</Link> : <span className="muted">sin número</span>}
                      <strong>{money(p.amount)}</strong>
                      <span className="muted">{PAYMENT_METHOD_LABELS[p.method] ?? p.method}</span>
                      {p.voided ? <Badge tone="danger">Anulado</Badge> : null}
                    </div>
                    <div className="muted cobro-receipt-lines">
                      {[...p.lines.map((l) => `${l.label}${l.who && many ? ` (${l.who})` : ''} ${money(l.amount)}`), ...(p.left > 0 ? [`quedó ${money(p.left)} a favor`] : [])].join(' · ') ||
                        'A cuenta'}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>

        <div className="cobro-right">
          <Card>
            <h2 className="cobro-step">
              <span className="cobro-step-n">3</span> Cobrar
            </h2>
            <div className="cobro-sum" id="cobro-resumen">
              <div className="cobro-sum-row">
                <span>Marcaste</span>
                <strong>{money(total)}</strong>
              </div>
              {credit > 0 ? (
                <label className="cobro-sum-row cobro-use-credit">
                  <span>
                    <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} /> Usar el saldo a favor ({money(credit)})
                  </span>
                  <strong>{creditUse ? `− ${money(creditUse)}` : '—'}</strong>
                </label>
              ) : null}
              <div className="cobro-sum-row cobro-sum-total">
                <span>Tiene que pagar</span>
                <strong id="cobro-a-pagar">{money(toPay)}</strong>
              </div>
            </div>
            <Field label="¿Cuánto entrega?" hint="Si entrega de más, queda a favor. Si entrega de menos, se paga primero lo más viejo.">
              <Input
                inputMode="decimal"
                className="cobro-amount"
                id="cobro-entrega"
                value={given ?? String(toPay)}
                onChange={(e) => setGiven(e.target.value)}
                onFocus={(e) => e.target.select()}
              />
            </Field>
            {given !== null && diff !== 0 ? (
              <p className={diff > 0 ? 'cobro-note-ok' : 'cobro-warn'}>{diff > 0 ? `Quedan ${money(diff)} a favor para la próxima.` : `Quedan ${money(-diff)} sin pagar.`}</p>
            ) : null}
            <div className="cobro-label">¿Cómo paga?</div>
            <div className="cobro-methods" role="group" aria-label="Cómo paga">
              {METHODS.map((m) => (
                <button key={m.key} type="button" className="cobro-method" aria-pressed={method === m.key} onClick={() => setMethod(m.key)}>
                  {m.icon} {m.label}
                </button>
              ))}
            </div>
            <Field label="El recibo va a nombre de">
              <Input value={payerName ?? v.payerName} onChange={(e) => setPayerName(e.target.value)} id="cobro-a-nombre" />
            </Field>
            {invoicing ? (
              <Field
                label="DNI para la factura (si lo sabés)"
                hint={`Se hace la Factura C de las cuotas${creditUse > 0 ? '' : ` (${money(cuotasPicked)})`}. Sin DNI sale a consumidor final.`}
                error={dniValue && (dniValue.length < 7 || dniValue.length > 8) ? 'El DNI tiene 7 u 8 números' : undefined}
              >
                <Input value={invoiceDni ?? v.invoicing?.lastDni ?? ''} onChange={(e) => setInvoiceDni(e.target.value)} inputMode="numeric" placeholder="Ej: 30123456" id="cobro-dni-factura" />
              </Field>
            ) : null}
            <Field label="Fecha">
              <Input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value || todayIso())} />
            </Field>
            <Button
              className="cobro-go"
              onClick={() => setConfirming(true)}
              disabled={(givenNum <= 0 && creditUse <= 0) || (invoicing && !!dniValue && (dniValue.length < 7 || dniValue.length > 8))}
              id="cobro-cobrar"
            >
              <CheckCircle2 /> {givenNum > 0 ? `Cobrar ${money(givenNum)}` : 'Usar el saldo a favor'}
            </Button>
            {total === 0 && givenNum > 0 ? <p className="muted cobro-hint">No marcaste nada: todo lo que entregue queda a favor.</p> : null}
          </Card>
        </div>
      </div>

      {confirming ? (
        <Modal
          title="¿Confirmás el cobro?"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                Volver
              </Button>
              <Button loading={busy} onClick={cobrar} id="cobro-confirmar">
                <CheckCircle2 /> Sí, cobrar
              </Button>
            </>
          }
        >
          <div className="cobro-confirm">
            {givenNum > 0 ? (
              <p>
                Cobrás <strong>{money(givenNum)}</strong> en <strong>{PAYMENT_METHOD_LABELS[method].toLowerCase()}</strong>, a nombre de <strong>{payerName ?? v.payerName}</strong>.
              </p>
            ) : null}
            {creditUse > 0 ? <p>Se usan {money(creditUse)} del saldo a favor.</p> : null}
            {invoicing ? <p>Se hace la Factura C de las cuotas {dniValue ? `a nombre del DNI ${dniValue}` : 'a consumidor final'}.</p> : null}
            {picked.length || extras.length ? (
              <ul>
                {picked.map((c) => (
                  <li key={c.id}>
                    {chargeText(c)}
                    {many ? ` (${c.who.firstName})` : ''} · {money(c.owed)}
                  </li>
                ))}
                {extras.map((x) => (
                  <li key={x.key}>
                    {x.label}
                    {x.period ? ` ${monthLabel(x.period)}` : ''}
                    {many ? ` (${x.who})` : ''} · {money(x.amount)}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No marcaste nada: queda todo a favor.</p>
            )}
            {diff > 0 ? <p className="cobro-note-ok">Quedan {money(diff)} a favor.</p> : diff < 0 ? <p className="cobro-warn">Quedan {money(-diff)} sin pagar.</p> : null}
          </div>
        </Modal>
      ) : null}
      {adding ? (
        <ExtraDialog
          people={v.people.map((p) => ({ kind: p.kind, id: p.id, name: `${p.firstName} ${p.lastName}`, first: p.firstName }))}
          plan={plan}
          onClose={() => setAdding(false)}
          onAdd={(x) => setExtras((e) => [...e, x])}
          onSaved={reload}
        />
      ) : null}
      {joining ? (
        <Modal title={`Sumar un familiar a ${v.family?.name ?? `la familia de ${main.firstName}`}`} onClose={() => setJoining(false)} wide>
          <p className="muted">Hermanos o familiares que pagan juntos. Así se ven todos juntos al cobrar y se aplica el descuento por hermano.</p>
          <PersonSearch
            autoFocus
            exclude={v.people.map((p) => `${p.kind}:${p.id}`)}
            onPick={async (h) => {
              try {
                await api.post('/cobros/familias/sumar', { to: { kind: main.kind, id: main.id }, person: { kind: h.kind, id: h.id } });
                toast.ok(`${h.firstName} ahora está en la familia`);
                setJoining(false);
                await reload();
              } catch (e) {
                toast.error(e);
              }
            }}
          />
        </Modal>
      ) : null}
      {renaming && v.family ? <RenameFamily family={v.family} onClose={() => setRenaming(false)} onSaved={reload} /> : null}
      {!canAll('fees', 'create') ? <p className="muted">Solo Secretaría y Tesorería pueden cobrar.</p> : null}
    </div>
  );
}

function RenameFamily({ family, onClose, onSaved }: { family: { id: string; name: string }; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = useState(family.name);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/cobros/familias/${family.id}`, { name });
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
      title="Nombre de la familia"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} onClick={save} disabled={!name.trim()}>
            Guardar
          </Button>
        </>
      }
    >
      <Field label="Nombre">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
    </Modal>
  );
}

/** Algo que paga y no estaba en la lista (una remera, la cuota de un mes que no se generó…), o anotar que lo debe. */
function ExtraDialog({
  people,
  plan,
  onClose,
  onAdd,
  onSaved,
}: {
  people: { kind: PersonKind; id: string; name: string; first: string }[];
  plan: CobroInicio['plan'];
  onClose: () => void;
  onAdd: (x: Extra) => void;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const concepts = useCashConcepts();
  const [who, setWho] = useState(`${people[0].kind}:${people[0].id}`);
  const [conceptId, setConceptId] = useState('');
  const [period, setPeriod] = useState(todayIso().slice(0, 7));
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = (concepts.data ?? []).filter((c) => c.kind === 'ingreso');
  const concept = list.find((c) => c.id === conceptId);
  const isCuota = concept?.chargeConcept === 'cuota';
  // Al elegir la cuota se propone el valor del plan
  useEffect(() => {
    if (isCuota && !amount && plan) setAmount(String(plan.monthlyAmount));
  }, [isCuota]); // eslint-disable-line react-hooks/exhaustive-deps
  const person = people.find((p) => `${p.kind}:${p.id}` === who)!;
  const value = Number(amount.replace(/\./g, '').replace(',', '.')) || 0;
  const valid = !!concept && value > 0 && (!isCuota || !!period);
  const payload = () => ({ person: { kind: person.kind, id: person.id }, conceptId, period: isCuota ? period : null, amount: value, description: description.trim() || null });
  const add = () => {
    if (!valid || !concept) return setError('Elegí qué es y escribí el monto');
    onAdd({ key: crypto.randomUUID(), ...payload(), who: person.first, label: description.trim() || (isCuota ? 'Cuota' : concept.name) });
    onClose();
  };
  const owe = async () => {
    if (!valid) return setError('Elegí qué es y escribí el monto');
    setBusy(true);
    try {
      await api.post('/cobros/cargos', payload());
      toast.ok('Anotado: queda en la lista de lo que debe');
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo guardar');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Paga algo que no está en la lista"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={owe} loading={busy} title="No lo paga ahora: queda anotado que lo debe">
            Solo anotar que lo debe
          </Button>
          <Button onClick={add} id="cobro-extra-agregar">
            <Plus /> Agregar al cobro
          </Button>
        </>
      }
    >
      <div className="form-grid">
        {people.length > 1 ? (
          <Field label="¿De quién es?" full>
            <Select value={who} onChange={(e) => setWho(e.target.value)}>
              {people.map((p) => (
                <option key={`${p.kind}:${p.id}`} value={`${p.kind}:${p.id}`}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="¿Qué paga?" full>
          <Select value={conceptId} onChange={(e) => setConceptId(e.target.value)} id="cobro-extra-concepto">
            <option value="">Elegí…</option>
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.code})
              </option>
            ))}
          </Select>
        </Field>
        {isCuota ? (
          <Field label="¿De qué mes?">
            <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
        ) : null}
        <Field label="Monto">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Ej: 7500" id="cobro-extra-monto" />
        </Field>
        <Field label="Detalle (opcional)" full>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ej: remera talle 12" />
        </Field>
      </div>
      {!list.length && !concepts.isLoading ? <p className="cobro-warn">Todavía no hay conceptos cargados: pedile a Tesorería que cargue el Excel.</p> : null}
      {error ? <p className="cobro-warn">{error}</p> : null}
    </Modal>
  );
}

