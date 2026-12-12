import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { CheckCircle2, Clock, FileText, KeyRound, Maximize2, Play, Plus, RefreshCw, Square, Trash2, Vote } from 'lucide-react';
import { COUNCIL_QUORUM_WHO, formatDate } from '@shared';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, ConfirmButton, Empty, ErrorBox, Loading, PageHeader, Tabs } from '../../components/ui';
import { DeleteCouncilDialog, NewVoteDialog, PersonalCodeDialog, ProjectorView, voteUrl } from './CouncilDialogs';
import { mmss, spaced, useRemaining, VoteResult } from './results';
import type { CouncilVoteView, DeskData, Quorum, RollRow } from './types';
import './council.css';

const VIA_LABEL: Record<string, string> = { qr: 'con su cuenta', mesa: 'lo marcó la mesa', codigo: 'con su código' };

/**
 * La mesa del Consejo: el código y su QR para dar el presente, la lista con el quórum, las votaciones y sus resultados.
 * Se actualiza sola cada pocos segundos mientras el Consejo está abierto.
 */
export function CouncilDeskPage() {
  const { minuteId } = useParams();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ['council', minuteId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<DeskData>(`/council/${minuteId}`),
    refetchInterval: (query) => (query.state.data?.minute.sessionStatus === 'abierta' ? 3000 : false),
  });
  const [projector, setProjector] = useState(false);
  const [newVote, setNewVote] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [codeFor, setCodeFor] = useState<RollRow | null>(null);
  const [filter, setFilter] = useState<'todos' | 'presentes' | 'faltan'>('todos');
  const [busy, setBusy] = useState<string | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const m = d.minute;
  const open = m.sessionStatus === 'abierta';
  const manage = d.canManage;
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const act = async (id: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(id);
    try {
      await fn();
      if (ok) toast.ok(ok);
      await refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };
  const openVote = d.votes.find((v) => v.status === 'abierta') ?? null;
  const closedVotes = d.votes.filter((v) => v.status === 'cerrada').reverse();
  const anyData = d.roll.some((p) => p.present) || d.votes.length > 0;
  const canToMinute = manage && d.canEditMinute && m.status !== 'aprobada' && anyData;

  return (
    <>
      <PageHeader
        crumbs={[{ to: '/consejo', label: 'Consejo de Grupo' }]}
        title={`Consejo del ${formatDate(m.date)}`}
        sub={
          <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {open ? <Badge tone="ok">En curso</Badge> : m.sessionStatus === 'cerrada' ? <Badge>Terminado</Badge> : <Badge tone="warn">Sin empezar</Badge>}
            <Link to={`/actas/${m.id}`}>
              Acta N° {m.number}/{m.year} · {m.title}
            </Link>
          </span>
        }
        actions={
          manage ? (
            <>
              {open ? (
                <>
                  <Button variant="secondary" onClick={() => setProjector(true)} id="cv-projector-btn">
                    <Maximize2 /> QR en grande
                  </Button>
                  <ConfirmButton
                    variant="secondary"
                    title="Terminar el Consejo"
                    message="Se cierra la votación que esté abierta y los códigos sin usar dejan de servir. La lista y los resultados quedan guardados. Si hace falta, se puede volver a abrir."
                    confirmLabel="Terminar"
                    onConfirm={() => act('close', () => api.post(`/council/${m.id}/close`), 'Consejo terminado')}
                  >
                    <Square /> Terminar el Consejo
                  </ConfirmButton>
                </>
              ) : m.status !== 'aprobada' ? (
                <Button id="cv-open" loading={busy === 'open'} onClick={() => void act('open', () => api.post(`/council/${m.id}/open`), 'Consejo abierto')} variant={m.sessionStatus ? 'secondary' : 'primary'}>
                  <Play /> {m.sessionStatus ? 'Volver a abrir' : 'Empezar el Consejo'}
                </Button>
              ) : null}
              {canToMinute ? (
                <ConfirmButton
                  variant="secondary"
                  title="Pasar al acta"
                  message="En «Asistentes» queda la lista de presentes con el quórum (reemplaza lo que haya), y al final de «Desarrollo y decisiones» se agregan los resultados de las votaciones. Lo demás del acta no se toca."
                  confirmLabel="Pasar al acta"
                  onConfirm={() => act('minute', () => api.post(`/council/${m.id}/to-minute`), 'Listo: está en el acta')}
                >
                  <FileText /> Pasar al acta
                </ConfirmButton>
              ) : null}
              {d.canDelete ? (
                <Button variant="ghost" onClick={() => setDeleting(true)} id="cv-delete-btn">
                  <Trash2 /> Borrar…
                </Button>
              ) : null}
            </>
          ) : null
        }
      />

      {!m.sessionStatus && manage ? (
        <div className="alert alert-info cv-intro">
          Al tocar <strong>Empezar el Consejo</strong> aparece un código con su QR: cada integrante lo escanea con el celular y queda presente. A quien no tiene cuenta le das un
          código personal desde la lista. Con quórum abrís las votaciones: la mitad más uno de {COUNCIL_QUORUM_WHO}. También podés marcar la lista a mano, por ejemplo para cargar Consejos anteriores.
          Cada presente tiene un voto y todos valen lo mismo.
        </div>
      ) : null}

      <div className={`cv-top ${open && manage && m.sessionCode ? '' : 'single'}`}>
        {open && manage && m.sessionCode ? (
          <Card title="Para dar el presente">
            <div className="cv-checkin" id="cv-checkin">
              <button type="button" className="cv-qr" onClick={() => setProjector(true)} title="Ver en grande">
                <QRCodeSVG value={voteUrl(`?c=${m.sessionCode}`)} size={168} marginSize={2} bgColor="#ffffff" fgColor="#1b1412" />
              </button>
              <div>
                <div className="cv-code">{spaced(m.sessionCode)}</div>
                <p className="muted" style={{ margin: '4px 0 10px' }}>
                  Escanean el QR con la cámara, o entran a <strong>{window.location.host}/votar</strong> y ponen el código. Quedan presentes con su cuenta.
                </p>
                <ConfirmButton
                  variant="ghost"
                  size="sm"
                  title="Cambiar el código"
                  message="Por si el código se compartió fuera de la sala. Quienes ya están presentes siguen presentes."
                  confirmLabel="Cambiar"
                  onConfirm={() => act('code', () => api.post(`/council/${m.id}/new-code`), 'Código nuevo')}
                >
                  <RefreshCw /> Cambiar el código
                </ConfirmButton>
              </div>
            </div>
          </Card>
        ) : null}
        <QuorumCard quorum={d.quorum} />
      </div>

      <Card
        title="Votaciones"
        actions={
          manage && open ? (
            <Button id="cv-new-vote-btn" size="sm" onClick={() => setNewVote(true)} disabled={!!openVote || !d.quorum.reached} title={!d.quorum.reached ? 'Hace falta quórum' : openVote ? 'Hay una votación abierta' : undefined}>
              <Plus /> Nueva votación
            </Button>
          ) : null
        }
      >
        {manage && open && !d.quorum.reached && !openVote ? (
          <p className="cv-hint">
            Para votar hace falta quórum: faltan <strong>{d.quorum.needed - d.quorum.present}</strong> {d.quorum.needed - d.quorum.present === 1 ? 'presente' : 'presentes'}.
          </p>
        ) : null}
        {openVote ? <LiveVote vote={openVote} present={d.quorum.present + d.quorum.others} serverNow={d.serverNow} manage={manage} canDelete={d.canDelete} busy={busy} act={act} /> : null}
        {closedVotes.length ? (
          <div className="cv-closed">
            {closedVotes.map((v) => (
              <ClosedVote key={v.id} vote={v} canDelete={d.canDelete} busy={busy} act={act} />
            ))}
          </div>
        ) : !openVote ? (
          <p className="muted" style={{ margin: 0 }}>
            {open ? 'Todavía no hubo votaciones.' : 'No hubo votaciones en este Consejo.'}
          </p>
        ) : null}
      </Card>

      <Card
        title="Lista"
        actions={
          <Tabs
            value={filter}
            onChange={setFilter}
            tabs={[
              { key: 'todos', label: `Todos (${d.roll.filter((p) => p.inRoll).length})` },
              { key: 'presentes', label: `Presentes (${d.roll.filter((p) => p.present).length})` },
              { key: 'faltan', label: `Faltan (${d.roll.filter((p) => p.inRoll && !p.present).length})` },
            ]}
          />
        }
      >
        {d.roll.length ? (
          <RollList roll={d.roll} filter={filter} manage={manage} open={open} busy={busy} minuteId={m.id} act={act} onCode={setCodeFor} />
        ) : (
          <Empty>No hay adultos con cargo en {m.year} ni representantes juveniles marcados.</Empty>
        )}
        <p className="muted cv-foot">
          Integran el Consejo los adultos con cargo en {m.year} y los representantes juveniles. Para el quórum cuentan solo {COUNCIL_QUORUM_WHO}: los
          equipos de apoyo y los demás adultos votan, pero no suman al quórum. Al lado de cada uno, a cuántos Consejos vino en el último año (contando este). Es
          solo para saberlo: todos los votos valen lo mismo.
        </p>
      </Card>

      {projector && m.sessionCode ? <ProjectorView code={m.sessionCode} present={d.quorum.present} members={d.quorum.members} needed={d.quorum.needed} onClose={() => setProjector(false)} /> : null}
      {newVote ? <NewVoteDialog data={d} onClose={() => setNewVote(false)} onDone={() => void refresh()} /> : null}
      {codeFor ? <PersonalCodeDialog minuteId={m.id} person={codeFor} onClose={() => setCodeFor(null)} onDone={() => void refresh()} /> : null}
      {deleting ? (
        <DeleteCouncilDialog
          data={d}
          onClose={() => setDeleting(false)}
          onDone={(all) => {
            setDeleting(false);
            void qc.invalidateQueries({ queryKey: ['council'] });
            void qc.invalidateQueries({ queryKey: ['library'] });
            if (all) navigate('/consejo', { replace: true });
          }}
        />
      ) : null}
    </>
  );
}

function QuorumCard({ quorum }: { quorum: Quorum }) {
  const pct = quorum.members ? Math.min(100, Math.round((quorum.present / quorum.members) * 100)) : 0;
  const mark = quorum.members ? Math.round((quorum.needed / quorum.members) * 100) : 0;
  return (
    <Card title="Quórum">
      <div className="cv-quorum" id="cv-quorum">
        <div className="cv-quorum-num">
          <strong>{quorum.present}</strong>
          <span className="muted">de {quorum.members} presentes</span>
        </div>
        <div className="cv-meter" aria-hidden>
          <span className={quorum.reached ? 'ok' : ''} style={{ width: `${pct}%` }} />
          <i style={{ left: `${mark}%` }} />
        </div>
        {quorum.reached ? (
          <Badge tone="ok">
            <CheckCircle2 size={14} /> Hay quórum ({quorum.needed})
          </Badge>
        ) : (
          <Badge tone="warn">
            Faltan {quorum.needed - quorum.present} para el quórum ({quorum.needed})
          </Badge>
        )}
        <p className="muted cv-quorum-who">
          Cuentan {COUNCIL_QUORUM_WHO}.
          {quorum.others ? ` Hay ${quorum.others} ${quorum.others === 1 ? 'presente más que vota' : 'presentes más que votan'} pero no ${quorum.others === 1 ? 'suma' : 'suman'} (equipos de apoyo y otros).` : ''}
        </p>
      </div>
    </Card>
  );
}

function LiveVote({
  vote,
  present,
  serverNow,
  manage,
  canDelete,
  busy,
  act,
}: {
  vote: CouncilVoteView;
  present: number;
  serverNow: string;
  manage: boolean;
  canDelete: boolean;
  busy: string | null;
  act: (id: string, fn: () => Promise<unknown>, ok?: string) => Promise<void>;
}) {
  const left = useRemaining(vote.closesAt, serverNow);
  return (
    <div className="cv-live" id="cv-live-vote">
      <div className="cv-live-head">
        <div>
          <div className="cv-live-title">{vote.title}</div>
          <div className="muted cv-meta">
            {vote.anonymous ? 'Secreta' : 'A la vista'} · {vote.options.map((o) => o.label).join(' · ')}
          </div>
        </div>
        <div className={`cv-clock ${left < 30_000 ? 'soon' : ''}`} aria-live="polite">
          <Clock /> {left > 0 ? mmss(left) : 'Cerrando…'}
        </div>
      </div>
      {vote.description ? <p className="cv-desc">{vote.description}</p> : null}
      <div className="cv-progress">
        <div className="cv-meter" aria-hidden>
          <span className="ok" style={{ width: `${present ? Math.min(100, (vote.votersCount / present) * 100) : 0}%` }} />
        </div>
        <span>
          Votaron <strong>{vote.votersCount}</strong> de {present} presentes. Los resultados se ven al cerrar.
        </span>
      </div>
      {vote.voters?.length ? <p className="muted cv-voted">Ya votaron: {vote.voters.map((x) => x.name).join(', ')}.</p> : null}
      {manage ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <Button size="sm" variant="secondary" loading={busy === 'extend'} onClick={() => void act('extend', () => api.post(`/council/votes/${vote.id}/extend`, { minutes: 1 }), 'Un minuto más')}>
            <Plus /> 1 minuto más
          </Button>
          <ConfirmButton size="sm" variant="secondary" title="Cerrar la votación" message="Se cierra ya y se ven los resultados. Quien no votó, no vota." confirmLabel="Cerrar" onConfirm={() => act('closevote', () => api.post(`/council/votes/${vote.id}/close`))}>
            <Square /> Cerrar ya
          </ConfirmButton>
          {!vote.votersCount ? (
            <ConfirmButton size="sm" variant="ghost" title="Borrar la votación" message="Nadie votó todavía: se borra como si no se hubiera abierto." confirmLabel="Borrar" onConfirm={() => act('delvote', () => api.del(`/council/votes/${vote.id}`), 'Votación borrada')}>
              <Trash2 /> Borrar
            </ConfirmButton>
          ) : canDelete ? (
            <DeleteVoteButton vote={vote} act={act} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Solo el superadmin: borra una votación con sus votos (para limpiar pruebas). */
function DeleteVoteButton({ vote, act }: { vote: CouncilVoteView; act: (id: string, fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const n = vote.votersCount;
  return (
    <ConfirmButton
      size="sm"
      variant="ghost"
      title="Borrar la votación"
      message={`«${vote.title}» se borra con ${n === 1 ? 'su voto' : `sus ${n} votos`}, como si no se hubiera hecho. Si ya la habías pasado al acta, también se saca de ahí. No se puede deshacer.`}
      confirmLabel="Borrar"
      onConfirm={() => act(`delvote-${vote.id}`, () => api.del(`/council/votes/${vote.id}`), 'Votación borrada')}
    >
      <Trash2 /> Borrar
    </ConfirmButton>
  );
}

function ClosedVote({
  vote,
  canDelete,
  act,
}: {
  vote: CouncilVoteView;
  canDelete: boolean;
  busy: string | null;
  act: (id: string, fn: () => Promise<unknown>, ok?: string) => Promise<void>;
}) {
  const named = !vote.anonymous && vote.voters?.length;
  return (
    <div className="cv-closed-item">
      <div className="cv-closed-head">
        <div className="cv-live-title">{vote.title}</div>
        {canDelete ? <DeleteVoteButton vote={vote} act={act} /> : null}
      </div>
      {vote.description ? <p className="cv-desc">{vote.description}</p> : null}
      <VoteResult vote={vote} />
      {named ? (
        <details className="cv-who">
          <summary>Quién votó qué</summary>
          <ul className="list-plain">
            {vote.voters!.map((x) => (
              <li key={x.key}>
                <span>{x.name}</span>
                <span className="muted">
                  {vote.options.find((o) => o.key === x.choice)?.label ?? '—'}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : vote.voters?.length ? (
        <details className="cv-who">
          <summary>Quién votó ({vote.voters.length})</summary>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            {vote.voters.map((x) => x.name).join(', ')}. Es secreta: no se registró qué votó cada uno.
          </p>
        </details>
      ) : null}
    </div>
  );
}

function RollList({
  roll,
  filter,
  manage,
  open,
  busy,
  minuteId,
  act,
  onCode,
}: {
  roll: RollRow[];
  filter: 'todos' | 'presentes' | 'faltan';
  manage: boolean;
  open: boolean;
  busy: string | null;
  minuteId: string;
  act: (id: string, fn: () => Promise<unknown>, ok?: string) => Promise<void>;
  onCode: (p: RollRow) => void;
}) {
  const shown = roll.filter((p) => (filter === 'presentes' ? p.present : filter === 'faltan' ? p.inRoll && !p.present : p.inRoll || p.present));
  const groups = [...new Set(shown.map((p) => p.group))];
  // Un grupo entero que no suma (equipos de apoyo, otros adultos) lo dice en el título; si no, cada persona.
  const noneCount = (g: string) => roll.filter((p) => p.group === g && p.inRoll).every((p) => !p.quorum);
  if (!shown.length) return <p className="muted">{filter === 'faltan' ? 'Están todos.' : 'Nadie todavía.'}</p>;
  return (
    <div className="cv-roll" id="cv-roll">
      {groups.map((g) => (
        <section key={g}>
          <h3>
            {g}
            {noneCount(g) && shown.some((p) => p.group === g && p.inRoll) ? <span className="muted cv-noquorum"> · no suman al quórum</span> : null}
          </h3>
          <ul className="list-plain">
            {shown
              .filter((p) => p.group === g)
              .map((p) => (
                <li key={p.key} className={p.present ? 'here' : ''}>
                  <label className="cv-person">
                    {manage ? (
                      <input
                        type="checkbox"
                        checked={p.present}
                        disabled={busy === p.key}
                        onChange={(e) => void act(p.key, () => api.post(`/council/${minuteId}/attendance`, { adultId: p.adultId, memberId: p.memberId, present: e.target.checked }))}
                        aria-label={`${p.name} presente`}
                      />
                    ) : (
                      <span className={`cv-dot ${p.present ? 'on' : ''}`} aria-label={p.present ? 'Presente' : 'Ausente'} />
                    )}
                    <span className="cv-person-text">
                      <span className="cv-person-name">{p.name}</span>
                      <span className="muted">
                        {p.detail}
                        {p.present && p.via ? ` · presente ${VIA_LABEL[p.via]}` : ''}
                        {!p.hasAccount ? ' · sin cuenta' : ''}
                        {p.inRoll && !p.quorum && !noneCount(g) ? ' · no suma al quórum' : ''}
                      </span>
                    </span>
                  </label>
                  <span className="cv-person-side">
                    <span className="cv-attended" title="Consejos a los que vino en el último año, contando este">
                      {p.attended} {p.attended === 1 ? 'Consejo' : 'Consejos'}
                    </span>
                    {manage && open && p.inRoll ? (
                      // Sobre todo para quien no tiene cuenta; a los demás también, por si no tienen el celular con la sesión abierta
                      <Button
                        size="sm"
                        variant={p.codePending ? 'secondary' : 'ghost'}
                        onClick={() => onCode(p)}
                        title="Código personal para votar sin cuenta"
                        aria-label={`Código personal para ${p.name}`}
                        className={p.hasAccount && !p.codePending && !p.codeUsed ? 'cv-code-btn-quiet' : ''}
                      >
                        <KeyRound />
                        {p.hasAccount && !p.codePending && !p.codeUsed ? null : p.codePending || p.codeUsed ? ' Otro código' : ' Código'}
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
          </ul>
        </section>
      ))}
      {open && !manage ? (
        <p className="muted">
          <Vote size={14} /> Para votar, entrá desde el celular a la sala con el código de la pantalla.
        </p>
      ) : null}
    </div>
  );
}
