import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Clock, LogIn, Users } from 'lucide-react';
import { ApiError, errorMessage, refreshSession } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Field, Input, Loading } from '../../components/ui';
import { AuthShell } from '../auth/LoginPage';
import { mmss, useRemaining, VoteResult } from './results';
import type { RoomData, RoomVote } from './types';
import './council.css';

// El celular que entró con el código personal guarda su token, uno por Consejo
const tokenKey = (minuteId: string) => `alconbar:consejo-votante:${minuteId}`;
const getToken = (minuteId: string) => {
  try {
    return localStorage.getItem(tokenKey(minuteId));
  } catch {
    return null;
  }
};
// Lo que votó en una votación secreta: queda solo en este celular, para que lo vea quien votó
const choiceKey = (voteId: string) => `alconbar:consejo-voto:${voteId}`;
const store = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* sin almacenamiento: no pasa nada */
  }
};
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

/** Pedidos a la sala con el token del código personal, si lo hay. */
async function room<T>(method: 'GET' | 'POST', path: string, minuteId: string | null, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = minuteId ? getToken(minuteId) : null;
  if (token) headers['x-consejo-votante'] = token;
  const go = () => fetch(`/api/v1/council-room${path}`, { method, headers, credentials: 'include', body: body === undefined ? undefined : JSON.stringify(body) });
  let res = await go();
  if (res.status === 401 && (await refreshSession())) res = await go();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Error ${res.status}`, data.code);
  return data as T;
}

/**
 * La sala de votación del Consejo (se abre al escanear el QR). Con la cuenta: da el presente y vota. Sin cuenta: con el
 * código personal que le dio la mesa. Anda sin el menú de la app, pensado para el celular.
 */
export function VoteRoomPage() {
  const { minuteId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { me, loading } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'joining' | 'needsLogin' | 'notInCouncil'>('idle');
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const started = useRef(false);

  const join = async (code: string) => {
    setError(null);
    setState('joining');
    try {
      const r = await room<{ minuteId: string; voterToken?: string; checkedIn?: boolean; needsLogin?: boolean; notInCouncil?: boolean }>('POST', '/join', null, { code });
      if (r.voterToken) store(tokenKey(r.minuteId), r.voterToken);
      if (r.needsLogin) {
        setPendingCode(code);
        setState('needsLogin');
        return;
      }
      if (r.notInCouncil) {
        setState('notInCouncil');
        return;
      }
      setState('idle');
      navigate(`/votar/${r.minuteId}`, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
      setState('idle');
    }
  };

  // Llegó escaneando un QR: el de la pantalla (?c=) o el personal (?p=). El código no queda en la barra de direcciones.
  useEffect(() => {
    if (loading || started.current) return;
    const c = params.get('c');
    const p = params.get('p');
    if (!c && !p) return;
    started.current = true;
    window.history.replaceState(null, '', minuteId ? `/votar/${minuteId}` : '/votar');
    void join((p ?? c)!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  // Sin código: si ya dio el presente en el Consejo abierto, vuelve directo a la sala
  const current = useQuery({
    queryKey: ['council-room-current'],
    queryFn: () => room<{ open: boolean; member: boolean; minuteId: string | null }>('GET', '/current', null),
    enabled: !minuteId && !!me && !params.get('c') && !params.get('p'),
  });
  useEffect(() => {
    if (!minuteId && current.data?.minuteId) navigate(`/votar/${current.data.minuteId}`, { replace: true });
  }, [current.data, minuteId, navigate]);

  if (loading || state === 'joining') {
    return (
      <AuthShell subtitle="Consejo de Grupo">
        <Loading />
      </AuthShell>
    );
  }
  if (minuteId) return <Room minuteId={minuteId} />;
  return (
    <AuthShell subtitle="Consejo de Grupo">
      <div className="cv-room" id="cv-room-join">
        <h1 className="cv-room-title">Votar en el Consejo</h1>
        {state === 'needsLogin' ? (
          <NeedsLogin code={pendingCode} onPersonal={join} />
        ) : state === 'notInCouncil' ? (
          <div className="alert alert-warn">
            Tu cuenta no figura entre quienes integran el Consejo este año (adultos con cargo y representantes juveniles). Si es un error, avisale a la mesa: te puede dar un
            código personal.
          </div>
        ) : (
          <CodeForm onSubmit={join} />
        )}
        {error ? <div className="alert alert-error">{error}</div> : null}
        <RoomFooter signedIn={!!me} />
      </div>
    </AuthShell>
  );
}

function CodeForm({ onSubmit, label = 'Código', hint }: { onSubmit: (code: string) => void; label?: string; hint?: string }) {
  const [code, setCode] = useState('');
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) onSubmit(code);
      }}
    >
      <p style={{ margin: 0 }}>
        Escaneá el QR de la pantalla con la cámara del celular, o escribí el código: <strong>6 letras</strong> (el de la pantalla) o <strong>6 números</strong> (el tuyo, si te lo
        dio la mesa).
      </p>
      <Field label={label} hint={hint}>
        <Input value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoComplete="off" inputMode="text" className="cv-code-input" placeholder="ABC DEF" aria-label="Código" />
      </Field>
      <Button type="submit" disabled={!code.trim()} style={{ width: '100%', justifyContent: 'center' }}>
        Entrar
      </Button>
    </form>
  );
}

function NeedsLogin({ code, onPersonal }: { code: string | null; onPersonal: (code: string) => void }) {
  const navigate = useNavigate();
  return (
    <div className="stack">
      <p style={{ margin: 0 }}>Para dar el presente, entrá con tu cuenta de ALCONBAR.</p>
      <Button onClick={() => navigate('/login', { state: { from: code ? `/votar?c=${encodeURIComponent(code)}` : '/votar' } })} style={{ width: '100%', justifyContent: 'center' }} id="cv-login">
        <LogIn /> Entrar con mi cuenta
      </Button>
      <div className="cv-or">¿No tenés cuenta?</div>
      <PersonalOnly onSubmit={onPersonal} />
    </div>
  );
}

function PersonalOnly({ onSubmit }: { onSubmit: (code: string) => void }) {
  const [code, setCode] = useState('');
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) onSubmit(code);
      }}
    >
      <Field label="Tu código personal" hint="Te lo da la mesa: son 6 números.">
        <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" className="cv-code-input" placeholder="123 456" aria-label="Código personal" />
      </Field>
      <Button type="submit" variant="secondary" disabled={!code.trim()} style={{ width: '100%', justifyContent: 'center' }}>
        Entrar con el código
      </Button>
    </form>
  );
}

function RoomFooter({ signedIn }: { signedIn: boolean }) {
  return signedIn ? (
    <p className="cv-room-foot">
      <Link to="/">Volver a ALCONBAR</Link>
    </p>
  ) : null;
}

function Room({ minuteId }: { minuteId: string }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const key = ['council-room', minuteId];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => {
      const r = await room<RoomData>('GET', `/${minuteId}`, minuteId);
      // La app cree que hay sesión pero el pedido llegó sin ella (venció el acceso): se renueva y se vuelve a pedir
      if (me && !r.signedIn && (await refreshSession())) return room<RoomData>('GET', `/${minuteId}`, minuteId);
      return r;
    },
    refetchInterval: (query) => (query.state.data?.sessionStatus === 'cerrada' ? false : 3000),
  });
  const d = q.data;
  // El token del código personal dejó de servir (la mesa dio otro): se olvida
  useEffect(() => {
    if (d && !d.me && getToken(minuteId)) store(tokenKey(minuteId), null);
  }, [d, minuteId]);
  const join = async (code: string) => {
    setError(null);
    try {
      const r = await room<{ minuteId: string; voterToken?: string; needsLogin?: boolean; notInCouncil?: boolean }>('POST', '/join', minuteId, { code });
      if (r.voterToken) store(tokenKey(r.minuteId), r.voterToken);
      if (r.notInCouncil) setError('Tu cuenta no figura entre quienes integran el Consejo este año.');
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <AuthShell subtitle="Consejo de Grupo">
      <div className="cv-room" id="cv-room">
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <div className="alert alert-error">{errorMessage(q.error)}</div>
        ) : d ? (
          <>
            <h1 className="cv-room-title">{d.minute.label}</h1>
            {d.sessionStatus === 'cerrada' ? <div className="alert alert-info">El Consejo terminó. Gracias por participar.</div> : null}
            {!d.me ? (
              d.sessionStatus === 'abierta' ? (
                me ? (
                  <CodeForm onSubmit={join} />
                ) : (
                  <NeedsLogin code={null} onPersonal={join} />
                )
              ) : (
                <p className="muted">Entrá con tu cuenta para ver los resultados.</p>
              )
            ) : !d.me.inRoll ? (
              <div className="alert alert-warn">Tu cuenta no figura entre quienes integran el Consejo este año. Si es un error, avisale a la mesa: te puede dar un código personal.</div>
            ) : !d.me.present ? (
              d.sessionStatus === 'abierta' ? (
                <>
                  <p style={{ margin: 0 }}>
                    Hola, <strong>{d.me.name}</strong>. Todavía no diste el presente.
                  </p>
                  <CodeForm onSubmit={join} label="Código de la pantalla" />
                </>
              ) : null
            ) : (
              <Present data={d} minuteId={minuteId} onChange={() => void qc.invalidateQueries({ queryKey: key })} />
            )}
            {error ? <div className="alert alert-error">{error}</div> : null}
          </>
        ) : null}
        <RoomFooter signedIn={!!me} />
      </div>
    </AuthShell>
  );
}

function Present({ data, minuteId, onChange }: { data: RoomData; minuteId: string; onChange: () => void }) {
  const me = data.me!;
  return (
    <>
      <div className="cv-me">
        <CheckCircle2 aria-hidden />
        <span>
          <strong>{me.name}</strong>: estás presente{me.via === 'codigo' ? ' (con tu código)' : ''}.
        </span>
      </div>
      {data.quorum ? (
        <p className="cv-room-quorum muted">
          <Users size={15} /> {data.quorum.present} de {data.quorum.members} presentes · {data.quorum.reached ? 'hay quórum' : `faltan ${data.quorum.needed - data.quorum.present} para el quórum`}
        </p>
      ) : null}
      {data.vote ? (
        <Ballot key={data.vote.id} vote={data.vote} present={data.quorum?.present ?? data.vote.presentCount} serverNow={data.serverNow ?? null} minuteId={minuteId} attended={me.attended ?? 1} weight={me.weight ?? 1} onVoted={onChange} />
      ) : data.sessionStatus === 'abierta' ? (
        <div className="cv-wait">
          <Clock aria-hidden />
          <span>No hay ninguna votación abierta. Cuando la mesa abra una, aparece acá sola.</span>
        </div>
      ) : null}
      {data.results?.length ? (
        <div className="cv-room-results">
          <h2>Resultados</h2>
          {data.results.map((v) => (
            <div key={v.id} className="cv-closed-item">
              <div className="cv-live-title">{v.title}</div>
              <VoteResult vote={v} myChoiceLabel={labelOf(v, v.myChoice ?? read(choiceKey(v.id)))} />
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

const labelOf = (v: RoomVote, key: string | null) => (key ? (v.options.find((o) => o.key === key)?.label ?? null) : null);

function Ballot({ vote, present, serverNow, minuteId, attended, weight, onVoted }: { vote: RoomVote; present: number; serverNow: string | null; minuteId: string; attended: number; weight: number; onVoted: () => void }) {
  const left = useRemaining(vote.closesAt, serverNow);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = vote.myChoice ?? read(choiceKey(vote.id));
  const cast = async () => {
    if (!pick) return;
    setBusy(true);
    setError(null);
    try {
      await room('POST', `/${minuteId}/votes/${vote.id}`, minuteId, { choice: pick });
      store(choiceKey(vote.id), pick);
      onVoted();
    } catch (e) {
      setError(errorMessage(e));
      onVoted();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cv-ballot" id="cv-ballot">
      <div className="cv-ballot-head">
        <span className="cv-ballot-kind">{vote.anonymous ? 'Votación secreta' : 'Votación a la vista'}</span>
        <span className={`cv-clock ${left < 30_000 ? 'soon' : ''}`}>
          <Clock /> {left > 0 ? mmss(left) : 'Cerrando…'}
        </span>
      </div>
      <h2 className="cv-ballot-title">{vote.title}</h2>
      {vote.description ? <p className="cv-desc">{vote.description}</p> : null}
      {vote.weighting === 'asistencia' ? (
        <p className="cv-weight">
          Tu voto vale <strong>{vote.myWeight ?? weight}</strong>: viniste a {attended} {attended === 1 ? 'Consejo' : 'Consejos'} en el último año, contando este.
        </p>
      ) : null}
      {vote.voted ? (
        <div className="cv-done" id="cv-voted">
          <CheckCircle2 aria-hidden />
          <div>
            <strong>Ya votaste.</strong>
            {mine ? <div>Tu voto: {labelOf(vote, mine)}{vote.anonymous ? ' (lo ves solo vos, en este celular)' : ''}</div> : null}
            <div className="muted">Los resultados aparecen cuando cierre.</div>
          </div>
        </div>
      ) : left > 0 ? (
        <>
          <div className="cv-choices" role="radiogroup" aria-label="Opciones">
            {vote.options.map((o) => (
              <button key={o.key} type="button" role="radio" aria-checked={pick === o.key} className={`cv-choice ${pick === o.key ? 'on' : ''}`} onClick={() => setPick(o.key)} disabled={busy}>
                {o.label}
              </button>
            ))}
          </div>
          <Button onClick={() => void cast()} disabled={!pick} loading={busy} style={{ width: '100%', justifyContent: 'center' }} id="cv-cast">
            {pick ? `Votar «${labelOf(vote, pick)}»` : 'Elegí una opción'}
          </Button>
          <p className="muted cv-small">Una vez que votás no se puede cambiar.{vote.anonymous ? ' Es secreta: no queda registrado qué votaste.' : ' Es a la vista: queda registrado qué votó cada uno.'}</p>
        </>
      ) : (
        <p className="muted">Se terminó el tiempo.</p>
      )}
      {error ? <div className="alert alert-error">{error}</div> : null}
      <p className="muted cv-small">
        Votaron {vote.votersCount} de {present} presentes.
      </p>
    </div>
  );
}
