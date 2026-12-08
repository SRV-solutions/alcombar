import { useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Plus, Trash2, Vote, X } from 'lucide-react';
import { COUNCIL_VOTE_PRESETS, COUNCIL_WEIGHTING_LABELS, type CouncilWeighting } from '@shared';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Button, Checkbox, Field, Input, Modal, Select, Textarea } from '../../components/ui';
import { spaced } from './results';
import type { DeskData } from './types';

/** La dirección para votar, con este mismo dominio. */
export const voteUrl = (query: string) => `${window.location.origin}/votar${query}`;
const hostText = () => `${window.location.host}/votar`;

/** El QR en grande, para proyectar o dar vuelta la compu hacia la sala. */
export function ProjectorView({ code, present, members, needed, onClose }: { code: string; present: number; members: number; needed: number; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="cv-projector" role="dialog" aria-modal="true" aria-label="Código para dar el presente">
      <button type="button" className="btn btn-ghost cv-projector-close" onClick={onClose} aria-label="Cerrar">
        <X /> Cerrar
      </button>
      <h1>Consejo de Grupo: dá el presente</h1>
      <div className="cv-projector-body">
        <QRCodeSVG value={voteUrl(`?c=${code}`)} size={512} marginSize={2} bgColor="#ffffff" fgColor="#1b1412" className="cv-projector-qr" />
        <div className="cv-projector-side">
          <p>Escaneá el código con la cámara del celular, o entrá a</p>
          <p className="cv-projector-url">{hostText()}</p>
          <p>y poné este código:</p>
          <p className="cv-projector-code">{spaced(code)}</p>
          <p className="cv-projector-count">
            Presentes: <strong>{present}</strong> de {members} · quórum {needed}
          </p>
        </div>
      </div>
    </div>
  );
}

/** El código personal para quien no tiene cuenta (o no tiene el celular a mano con la sesión iniciada). */
export function PersonalCodeDialog({ minuteId, person, onClose, onDone }: { minuteId: string; person: { name: string; adultId: string | null; memberId: string | null }; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const generate = async () => {
    setBusy(true);
    try {
      setData(await api.post<{ code: string; expiresAt: string }>(`/council/${minuteId}/personal-code`, { adultId: person.adultId, memberId: person.memberId }));
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Código para ${person.name}`}
      onClose={onClose}
      footer={
        data ? (
          <Button onClick={onClose}>Listo</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancelar
            </Button>
            <Button loading={busy} onClick={() => void generate()} id="cv-code-go">
              Dar el código
            </Button>
          </>
        )
      }
    >
      {data ? (
        <div className="cv-personal" id="cv-personal-code">
          <QRCodeSVG value={voteUrl(`?p=${data.code}`)} size={180} marginSize={2} bgColor="#ffffff" fgColor="#1b1412" />
          <div>
            <div className="cv-personal-code">{spaced(data.code)}</div>
            <p className="muted" style={{ margin: '6px 0 0' }}>
              Que lo escanee, o que entre a <strong>{hostText()}</strong> y lo escriba. Sirve una sola vez, en un celular, hasta las{' '}
              {new Date(data.expiresAt).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })} h. Ya quedó presente.
            </p>
          </div>
        </div>
      ) : (
        <p style={{ margin: 0 }}>
          Para quien no tiene cuenta en ALCONBAR (o no la tiene abierta en el celular): queda presente y vota desde cualquier celular con un código de 6 números. Si ya
          tenía un código, el anterior deja de servir.
        </p>
      )}
    </Modal>
  );
}

const MINUTES = [1, 2, 3, 5, 10, 15];

/** Nueva votación: qué se vota, las opciones, si es secreta, cuánto vale cada voto y cuánto tiempo hay. */
export function NewVoteDialog({ data, onClose, onDone }: { data: DeskData; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<'sino' | 'eleccion'>('sino');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [options, setOptions] = useState<string[]>([...COUNCIL_VOTE_PRESETS.sino]);
  const [anonymous, setAnonymous] = useState(true);
  const [weighting, setWeighting] = useState<CouncilWeighting>('igual');
  const [minutes, setMinutes] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const present = data.roll.filter((p) => p.present && p.inRoll);
  const heavier = present.filter((p) => p.attended > 1).length;
  const names = useMemo(() => data.roll.filter((p) => p.inRoll).map((p) => p.name), [data.roll]);

  const pickKind = (k: 'sino' | 'eleccion') => {
    setKind(k);
    setOptions(k === 'sino' ? [...COUNCIL_VOTE_PRESETS.sino] : ['', '', ...COUNCIL_VOTE_PRESETS.eleccion]);
    if (k === 'eleccion' && !title) setTitle('Elección de ');
  };
  const setOption = (i: number, v: string) => setOptions((o) => o.map((x, j) => (j === i ? v : x)));
  const go = async () => {
    setError(null);
    const clean = options.map((o) => o.trim()).filter(Boolean);
    if (!title.trim()) return setError('Poné qué se vota');
    if (clean.length < 2) return setError('Poné al menos dos opciones');
    setBusy(true);
    try {
      await api.post(`/council/${data.minute.id}/votes`, { title, description, options: clean, anonymous, weighting, minutes });
      toast.ok('Votación abierta');
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.details) setError(Object.values(e.details)[0]);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Nueva votación"
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} onClick={() => void go()} id="cv-vote-go">
            <Vote /> Abrir la votación ({minutes} min)
          </Button>
        </>
      }
    >
      <div className="stack" id="cv-new-vote">
        <div className="cv-kind" role="radiogroup" aria-label="Tipo de votación">
          <button type="button" role="radio" aria-checked={kind === 'sino'} className={kind === 'sino' ? 'on' : ''} onClick={() => pickKind('sino')}>
            <strong>Aprobar o no</strong>
            <span>A favor · En contra · Abstención</span>
          </button>
          <button type="button" role="radio" aria-checked={kind === 'eleccion'} className={kind === 'eleccion' ? 'on' : ''} onClick={() => pickKind('eleccion')}>
            <strong>Elegir entre opciones</strong>
            <span>Personas (Jefe/a de Grupo) o propuestas</span>
          </button>
        </div>
        <Field label="Qué se vota">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'sino' ? 'Ej.: ¿Aprobamos el presupuesto del campamento?' : 'Ej.: Elección de Jefe/a de Grupo'} maxLength={200} autoFocus />
        </Field>
        <Field label="Aclaración (opcional)">
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </Field>
        <Field label="Opciones" hint={kind === 'eleccion' ? 'Una por renglón. «En blanco» es para quien no elige a nadie: si no la querés, borrala.' : undefined}>
          <div className="cv-options">
            {options.map((o, i) => (
              <div key={i} className="cv-option-row">
                <Input value={o} onChange={(e) => setOption(i, e.target.value)} placeholder={`Opción ${i + 1}`} maxLength={80} list={kind === 'eleccion' ? 'cv-roll-names' : undefined} aria-label={`Opción ${i + 1}`} />
                <Button variant="ghost" size="sm" onClick={() => setOptions((x) => x.filter((_, j) => j !== i))} disabled={options.length <= 2} aria-label="Quitar opción">
                  <Trash2 />
                </Button>
              </div>
            ))}
            <datalist id="cv-roll-names">
              {names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            {options.length < 20 ? (
              <Button variant="ghost" size="sm" onClick={() => setOptions((x) => [...x, ''])}>
                <Plus /> Otra opción
              </Button>
            ) : null}
          </div>
        </Field>
        <Checkbox label="Voto secreto: no queda registrado qué votó cada uno (sí quién votó)" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
        <fieldset className="cv-weighting">
          <legend>Cuánto vale cada voto (lo decide el Consejo)</legend>
          {(['igual', 'asistencia'] as const).map((w) => (
            <label key={w} className={weighting === w ? 'on' : ''}>
              <input type="radio" name="cv-weighting" checked={weighting === w} onChange={() => setWeighting(w)} />
              <span>
                <strong>{COUNCIL_WEIGHTING_LABELS[w]}</strong>
                <span className="muted">
                  {w === 'igual'
                    ? 'Cada presente, un voto.'
                    : `Cada uno suma un punto por Consejo al que vino en el último año, contando este (mínimo 1). Hoy ${heavier} de los ${present.length} presentes valen más de 1.`}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <Field label="Tiempo para votar">
          <Select value={String(minutes)} onChange={(e) => setMinutes(Number(e.target.value))} style={{ width: 'auto' }}>
            {MINUTES.map((m) => (
              <option key={m} value={m}>
                {m === 1 ? '1 minuto' : `${m} minutos`}
              </option>
            ))}
          </Select>
        </Field>
        {error ? <div className="alert alert-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

/**
 * Borrar un Consejo (solo el superadmin, para limpiar pruebas): la lista y las votaciones,
 * o también el acta entera. No se puede deshacer.
 */
export function DeleteCouncilDialog({ data, onClose, onDone }: { data: DeskData; onClose: () => void; onDone: (all: boolean) => void }) {
  const toast = useToast();
  const m = data.minute;
  const approved = m.status === 'aprobada';
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const present = data.roll.filter((p) => p.present).length;
  const votes = data.votes.length;
  const what = `${present} ${present === 1 ? 'presente' : 'presentes'} y ${votes} ${votes === 1 ? 'votación' : 'votaciones'}`;
  const go = async () => {
    setBusy(true);
    try {
      await api.del(`/council/${m.id}${all ? '?todo=1' : ''}`);
      toast.ok(all ? 'Consejo y acta borrados' : 'Lista y votaciones borradas');
      onDone(all);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Borrar el Consejo"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void go()} id="cv-delete-go">
            <Trash2 /> {all ? 'Borrar todo' : 'Borrar lista y votaciones'}
          </Button>
        </>
      }
    >
      <div className="stack" id="cv-delete">
        <p style={{ margin: 0 }}>
          Es para limpiar pruebas. Este Consejo tiene {what}. <strong>No se puede deshacer</strong>, y lo que se borre deja de contar para el voto por asistencia.
        </p>
        <fieldset className="cv-weighting">
          <legend>Qué se borra</legend>
          <label className={!all ? 'on' : ''}>
            <input type="radio" name="cv-delete-what" checked={!all} onChange={() => setAll(false)} />
            <span>
              <strong>La lista y las votaciones</strong>
              <span className="muted">
                El acta N° {m.number}/{m.year} queda, como si el Consejo no se hubiera abierto en la app. Si lo habías pasado al acta, se saca lo que se escribió ahí
                {approved ? ' (salvo que el acta esté aprobada: esa no se toca)' : ''}.
              </span>
            </span>
          </label>
          <label className={all ? 'on' : ''} aria-disabled={approved}>
            <input type="radio" name="cv-delete-what" checked={all} onChange={() => setAll(true)} disabled={approved} />
            <span>
              <strong>Todo, también el acta N° {m.number}/{m.year}</strong>
              <span className="muted">{approved ? 'No se puede: el acta está aprobada.' : `«${m.title}» desaparece, con su orden del día y lo que tenga escrito.`}</span>
            </span>
          </label>
        </fieldset>
      </div>
    </Modal>
  );
}
