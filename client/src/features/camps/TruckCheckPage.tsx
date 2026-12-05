import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Check, Lock, Minus, Plus, RotateCcw, Undo2 } from 'lucide-react';
import { TRUCK_STAGE_KEYS, TRUCK_STAGES, truckLineState, type TruckStage } from '@shared';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Badge, Button, ConfirmButton, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Textarea } from '../../components/ui';
import { campDates } from './CampsPage';
import { CampTruckPanel } from './CampTruckPanel';
import { checkOf, countOf, expectedOf, lineStateOf, STATE_TONE, stageSummary, truckKey, useTruck, type TruckCount, type TruckData, type TruckLine } from './truck';
import './camps.css';

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
const backTo = (d: TruckData) => (d.canSeeCamp ? `/campamentos/${d.camp.id}?tab=camion` : `/campamentos/${d.camp.id}/camion`);

/** /campamentos/:id/camion: el camión solo (para los que están a cargo y no ven el campamento). */
export function TruckPage() {
  const { id } = useParams();
  const q = useTruck(id!);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  return (
    <>
      <PageHeader
        title={`Camión · ${d.camp.name}`}
        sub={campDates(d.camp.startDate, d.camp.endDate)}
        crumbs={d.canSeeCamp ? [{ to: `/campamentos/${d.camp.id}`, label: d.camp.name }] : [{ to: '/inventario/camion', label: 'Inventario · Camión' }]}
      />
      <CampTruckPanel campId={d.camp.id} />
    </>
  );
}

type Filter = 'todas' | 'pendientes' | 'problemas';

/** /campamentos/:id/camion/:etapa: el control, cosa por cosa. Pensado para el celular, con varios contando a la vez. */
export function TruckCheckPage() {
  const { id, etapa } = useParams();
  const navigate = useNavigate();
  const stage = ((TRUCK_STAGE_KEYS as readonly string[]).includes(etapa ?? '') ? etapa : 'salida') as TruckStage;
  const q = useTruck(id!, true);
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('todas');
  const [closing, setClosing] = useState(false);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const info = TRUCK_STAGES.find((s) => s.key === stage)!;
  const k = checkOf(d, stage);
  const closed = !!k.closedAt;
  const editable = d.canWork && !closed;
  const s = stageSummary(d, stage);
  const problems = (l: TruckLine) => ['falta', 'rota', 'sobra'].includes(lineStateOf(d, stage, l));
  const shown = d.lines.filter((l) => (filter === 'pendientes' ? !countOf(d, stage, l.id) : filter === 'problemas' ? problems(l) : true));
  const nProblems = d.lines.filter(problems).length;
  return (
    <div className="truck-check">
      <PageHeader
        title={info.label}
        sub={
          <>
            {d.camp.name} · {campDates(d.camp.startDate, d.camp.endDate)}
          </>
        }
        crumbs={[{ to: backTo(d), label: `Camión · ${d.camp.name}` }]}
      />
      <div className="tabs truck-stage-tabs" role="tablist">
        {TRUCK_STAGES.map((t) => {
          const kk = checkOf(d, t.key);
          return (
            <button key={t.key} role="tab" aria-selected={t.key === stage} className={`tab ${t.key === stage ? 'active' : ''}`} onClick={() => navigate(`/campamentos/${d.camp.id}/camion/${t.key}`, { replace: true })}>
              {t.short}
              {kk.closedAt ? ' ✓' : ''}
            </button>
          );
        })}
      </div>
      <p className="muted small" style={{ margin: '4px 0 10px' }}>
        {info.hint}
        {(stage === 'llegada' || stage === 'regreso') && checkOf(d, 'salida').counts.length ? ' Tienen que estar las que salieron en la carga en el Grupo.' : ''}
      </p>

      {closed ? (
        <div className="truck-closed">
          <Lock />
          <div>
            <strong>Control cerrado</strong>
            {k.closedBy ? ` por ${k.closedBy}` : ''} el {when(k.closedAt)}.{k.notes ? <div className="muted">{k.notes}</div> : null}
          </div>
          {d.canWork ? (
            <ConfirmButton
              size="sm"
              variant="secondary"
              title="Reabrir el control"
              message="Se puede volver a contar y después cerrarlo de nuevo."
              confirmLabel="Reabrir"
              onConfirm={async () => {
                try {
                  await api.post(`/camps/${d.camp.id}/truck/checks/${stage}/reopen`);
                  await q.refetch();
                } catch (e) {
                  toast.error(e);
                }
              }}
            >
              <RotateCcw /> Reabrir
            </ConfirmButton>
          ) : null}
        </div>
      ) : null}

      {!d.lines.length ? (
        <Empty>
          La lista del camión está vacía. <Link to={backTo(d)}>Armala primero</Link>.
        </Empty>
      ) : (
        <>
          <div className="truck-progress" aria-label="Avance">
            <div className="ts-bar">
              <span style={{ width: `${(100 * s.checked) / (s.total || 1)}%` }} />
            </div>
            <span>
              <strong>{s.checked}</strong> de {s.total} controladas
              {nProblems ? <span className="danger-text"> · {nProblems === 1 ? '1 con problemas' : `${nProblems} con problemas`}</span> : null}
            </span>
          </div>
          <div className="row truck-filter" role="group" aria-label="Mostrar">
            {(
              [
                ['todas', `Todas (${d.lines.length})`],
                ['pendientes', `Sin controlar (${s.total - s.checked})`],
                ['problemas', `Con problemas (${nProblems})`],
              ] as const
            ).map(([key, label]) => (
              <button key={key} className={`chip ${filter === key ? 'on' : ''}`} onClick={() => setFilter(key)}>
                {label}
              </button>
            ))}
          </div>
          <div className="truck-rows">
            {shown.map((l) => (
              <CheckRow key={l.id} d={d} stage={stage} line={l} editable={editable} />
            ))}
            {!shown.length ? <Empty>{filter === 'pendientes' ? 'Ya está todo controlado.' : 'Nada con problemas.'}</Empty> : null}
          </div>
          {editable ? (
            <div className="truck-footer">
              <span>{s.checked === s.total ? 'Está todo controlado.' : `Faltan controlar ${s.total - s.checked}.`}</span>
              <Button id="btn-truck-close" disabled={!s.checked} onClick={() => setClosing(true)}>
                <Lock /> Cerrar el control
              </Button>
            </div>
          ) : null}
        </>
      )}
      {closing ? <CloseDialog d={d} stage={stage} onClose={() => setClosing(false)} onDone={() => q.refetch()} /> : null}
    </div>
  );
}

/** Una cosa de la lista en el control: «Están todas» de un toque, o contar las que están y las rotas. Se guarda solo. */
function CheckRow({ d, stage, line, editable }: { d: TruckData; stage: TruckStage; line: TruckLine; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const server = countOf(d, stage, line.id);
  const exp = expectedOf(d, stage, line);
  const [draft, setDraft] = useState<{ count: number; broken: number; notes: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number>();
  const dirty = useRef(false);
  // Lo que cuentan otros llega solo (cada 15 s); si estoy tocando esta cosa, no la piso
  useEffect(() => {
    if (!dirty.current) setDraft(null);
  }, [server?.count, server?.broken, server?.notes]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const cur = draft ?? (server ? { count: server.count, broken: server.broken, notes: server.notes ?? '' } : null);
  const st = truckLineState(exp, cur);

  const patchCache = (c: TruckCount | null) =>
    qc.setQueryData<TruckData>(truckKey(d.camp.id), (old) =>
      old
        ? { ...old, checks: old.checks.map((k) => (k.stage === stage ? { ...k, startedAt: k.startedAt ?? new Date().toISOString(), counts: [...k.counts.filter((x) => x.lineId !== line.id), ...(c ? [c] : [])] } : k)) }
        : old,
    );
  const send = async (v: { count: number; broken: number; notes: string }) => {
    setSaving(true);
    try {
      const r = await api.put<{ checkedBy: string | null }>(`/camps/${d.camp.id}/truck/checks/${stage}/lines/${line.id}`, { count: v.count, broken: v.broken, notes: v.notes.trim() || null });
      dirty.current = false;
      setFailed(false);
      patchCache({ lineId: line.id, count: v.count, broken: v.broken, notes: v.notes.trim() || null, checkedBy: r.checkedBy, checkedAt: new Date().toISOString() });
      setDraft(null);
    } catch (e) {
      setFailed(true);
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };
  const change = (v: { count: number; broken: number; notes: string }, wait = 700) => {
    const fixed = { ...v, count: Math.max(0, Math.min(9999, v.count)), broken: Math.max(0, Math.min(v.broken, Math.max(0, v.count))) };
    dirty.current = true;
    setDraft(fixed);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => send(fixed), wait);
  };
  const undo = async () => {
    window.clearTimeout(timer.current);
    try {
      await api.del(`/camps/${d.camp.id}/truck/checks/${stage}/lines/${line.id}`);
      dirty.current = false;
      setDraft(null);
      setOpen(false);
      patchCache(null);
    } catch (e) {
      toast.error(e);
    }
  };
  const missing = cur ? Math.max(0, exp - cur.count) : 0;
  return (
    <div className={`truck-row ${st}`} id={`truck-row-${line.id}`}>
      <div className="tr-head">
        <div className="tr-name">
          <strong>{line.name}</strong>
          {line.owner ? <span className="muted small"> · de {line.owner.code}</span> : null}
          {line.notes ? <div className="muted small">{line.notes}</div> : null}
        </div>
        <div className="tr-exp" title="Las que tienen que estar">
          <span className="tr-exp-n">{exp}</span>
          <span className="muted small">van</span>
        </div>
      </div>
      {cur ? (
        <div className="tr-state">
          <Badge tone={STATE_TONE[st]}>
            {st === 'falta' ? (missing === 1 ? 'Falta 1' : `Faltan ${missing}`) : st === 'sobra' ? `Sobran ${cur.count - exp}` : cur.count === 1 ? 'Está' : `Están las ${cur.count}`}
            {cur.broken ? ` · ${cur.broken === 1 ? '1 rota' : `${cur.broken} rotas`}` : ''}
          </Badge>
          <span className="muted small">
            {saving ? 'Guardando…' : failed ? <span className="danger-text">No se guardó</span> : server?.checkedBy ? `${server.checkedBy} · ${when(server.checkedAt)}` : ''}
          </span>
          {failed && draft ? (
            <Button size="sm" variant="secondary" onClick={() => send(draft)}>
              Reintentar
            </Button>
          ) : null}
        </div>
      ) : null}
      {editable ? (
        open || (cur && st !== 'ok') ? (
          <div className="tr-edit">
            <Stepper label="Están" value={cur?.count ?? exp} onChange={(n) => change({ count: n, broken: cur?.broken ?? 0, notes: cur?.notes ?? '' })} />
            <Stepper label="Rotas" value={cur?.broken ?? 0} max={cur?.count ?? exp} onChange={(n) => change({ count: cur?.count ?? exp, broken: n, notes: cur?.notes ?? '' })} />
            <Field label="Nota" full>
              <Input
                value={cur?.notes ?? ''}
                maxLength={300}
                placeholder="Qué pasó, dónde quedó…"
                onChange={(e) => change({ count: cur?.count ?? exp, broken: cur?.broken ?? 0, notes: e.target.value }, 1200)}
              />
            </Field>
            <div className="row" style={{ gap: 6 }}>
              {!cur || cur.count !== exp || cur.broken ? (
                <Button size="sm" variant="secondary" onClick={() => change({ count: exp, broken: 0, notes: cur?.notes ?? '' }, 0)}>
                  <Check /> Están las {exp}
                </Button>
              ) : null}
              {cur ? (
                <Button size="sm" variant="ghost" onClick={undo} title="Vuelve a quedar sin controlar">
                  <Undo2 /> Deshacer
                </Button>
              ) : null}
              {open ? (
                <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                  Listo
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="tr-quick">
            {!cur ? (
              <Button className="tr-all" onClick={() => change({ count: exp, broken: 0, notes: '' }, 0)}>
                <Check /> {exp === 1 ? 'Está' : `Están las ${exp}`}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => setOpen(true)}>
              {cur ? 'Cambiar' : 'Contar'}
            </Button>
            {cur ? (
              <Button variant="ghost" onClick={undo} title="Vuelve a quedar sin controlar">
                <Undo2 /> Deshacer
              </Button>
            ) : null}
          </div>
        )
      ) : null}
    </div>
  );
}

function Stepper({ label, value, max = 9999, onChange }: { label: string; value: number; max?: number; onChange: (n: number) => void }) {
  return (
    <div className="stepper">
      <span className="stepper-label">{label}</span>
      <button type="button" className="btn btn-secondary btn-icon" aria-label={`${label}: una menos`} disabled={value <= 0} onClick={() => onChange(value - 1)}>
        <Minus />
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        value={value}
        aria-label={label}
        onFocus={(e) => e.target.select()}
        onChange={(e) => onChange(e.target.value === '' ? 0 : Math.floor(Number(e.target.value)) || 0)}
      />
      <button type="button" className="btn btn-secondary btn-icon" aria-label={`${label}: una más`} disabled={value >= max} onClick={() => onChange(value + 1)}>
        <Plus />
      </button>
    </div>
  );
}

function CloseDialog({ d, stage, onClose, onDone }: { d: TruckData; stage: TruckStage; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const s = stageSummary(d, stage);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = s.total - s.checked;
  return (
    <Modal
      title={`Cerrar: ${TRUCK_STAGES.find((x) => x.key === stage)!.label}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Seguir contando
          </Button>
          <Button
            loading={busy}
            id="btn-truck-close-ok"
            onClick={async () => {
              setBusy(true);
              try {
                await api.post(`/camps/${d.camp.id}/truck/checks/${stage}/close`, { notes: notes.trim() || null });
                toast.ok('Control cerrado');
                onDone();
                onClose();
              } catch (e) {
                toast.error(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Cerrar el control
          </Button>
        </>
      }
    >
      {!s.missing.length && !s.broken.length && !pending ? <p className="truck-result ok">Está todo.</p> : null}
      {pending ? (
        <p className="warn-text" style={{ marginTop: 0 }}>
          {pending === 1 ? 'Queda 1 cosa sin controlar' : `Quedan ${pending} cosas sin controlar`}: quedan así, como no controladas.
        </p>
      ) : null}
      {s.missing.length || s.broken.length ? (
        <div className="truck-result bad">
          <ul>
            {s.missing.map((m) => (
              <li key={`f${m.line.id}`}>
                {m.line.name}: {m.n === 1 ? 'falta 1' : `faltan ${m.n}`}
              </li>
            ))}
            {s.broken.map((m) => (
              <li key={`r${m.line.id}`}>
                {m.line.name}: {m.n === 1 ? '1 rota' : `${m.n} rotas`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {s.extra.length ? <p className="muted small">Sobran: {s.extra.map((m) => `${m.n} ${m.line.name}`).join(', ')}.</p> : null}
      <Field label="Notas del control" hint="Opcional: quién manejó, a qué hora, qué quedó pendiente…" full>
        <Textarea rows={3} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </Modal>
  );
}
