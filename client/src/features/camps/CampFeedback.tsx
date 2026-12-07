import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Lightbulb, ThumbsUp, Trash2, Wrench } from 'lucide-react';
import { formatDate } from '@shared';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, ConfirmButton, ErrorBox, Loading, Textarea } from '../../components/ui';
import { campDates } from './CampsPage';
import type { CampDetail } from './types';

// ---------------- En vivo: el campamento de una unidad sigue al del Grupo ----------------
interface CampLive {
  self: string;
  parent: string | null;
  parentName: string | null;
}

/**
 * El campamento de una unidad que cuelga del del Grupo: lo que cambia Jefatura (fechas, lugar, transporte, grilla
 * común) aparece solo, sin recargar. Con la pantalla a la vista se consulta cada 15 segundos y al volver a la pestaña.
 */
export function useCampLive(id: string | undefined, enabled: boolean) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['camp-live', id],
    queryFn: () => api.get<CampLive>(`/camps/${id}/live`),
    enabled: !!id && enabled,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const last = useRef<{ id: string; self: string; parent: string | null } | null>(null);
  useEffect(() => {
    const d = q.data;
    if (!d || !id) return;
    const before = last.current?.id === id ? last.current : null;
    last.current = { id, self: d.self, parent: d.parent };
    if (!before) return;
    if (before.parent !== d.parent) {
      void qc.invalidateQueries({ queryKey: ['camp', id] });
      toast.info(`Jefatura actualizó «${d.parentName ?? 'el campamento del Grupo'}»: ya ves los cambios`);
    } else if (before.self !== d.self) void qc.invalidateQueries({ queryKey: ['camp', id] });
  }, [q.data, id, qc, toast]);
}

// ---------------- Lo que aprendimos ----------------
type Kind = 'bien' | 'mejorar';
interface FeedbackItem {
  id: string;
  kind: Kind;
  text: string;
  createdAt: string;
  author: { id: string; name: string } | null;
  canDelete?: boolean;
}
interface FeedbackData {
  items: FeedbackItem[];
  canAdd: boolean;
  previous: { camp: { id: string; name: string; startDate: string; endDate: string; place: string | null; sameSite: boolean }; items: FeedbackItem[] }[];
}

const KIND: Record<Kind, { label: string; icon: JSX.Element; tone: 'ok' | 'warn' }> = {
  bien: { label: 'Salió bien', icon: <ThumbsUp />, tone: 'ok' },
  mejorar: { label: 'Para mejorar', icon: <Wrench />, tone: 'warn' },
};

function FeedbackList({ items, onDelete }: { items: FeedbackItem[]; onDelete?: (f: FeedbackItem) => Promise<unknown> }) {
  return (
    <ul className="feedback-list">
      {items.map((f) => (
        <li key={f.id} className={`feedback-item is-${f.kind}`}>
          <span className="feedback-icon" title={KIND[f.kind].label} aria-label={KIND[f.kind].label}>
            {KIND[f.kind].icon}
          </span>
          <div className="feedback-body">
            <div className="feedback-text">{f.text}</div>
            <div className="muted feedback-meta">
              {f.author?.name ?? 'Sin nombre'} · {formatDate(f.createdAt.slice(0, 10))}
            </div>
          </div>
          {onDelete && f.canDelete ? (
            <ConfirmButton variant="secondary" size="sm" title="Borrar lo que escribiste" message={`«${f.text.slice(0, 120)}»`} confirmLabel="Borrar" onConfirm={() => onDelete(f)}>
              <Trash2 />
            </ConfirmButton>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Lo que aprendimos en el campamento: lo que salió bien y lo que hay que mejorar («nos costó organizarnos»). Lo escribe
 * cualquiera que ve el campamento, con su nombre. Abajo, lo de los campamentos anteriores de la misma unidad (o del
 * Grupo) y del mismo lugar, para tenerlo a mano al armar este.
 */
export function CampFeedbackCard({ c }: { c: CampDetail }) {
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['camp-feedback', c.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<FeedbackData>(`/camps/${c.id}/feedback`) });
  const [kind, setKind] = useState<Kind>('mejorar');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api.post(`/camps/${c.id}/feedback`, { kind, text: text.trim() });
      setText('');
      toast.ok('Anotado: queda para los próximos campamentos');
      await qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (f: FeedbackItem) => {
    await api.del(`/camps/${c.id}/feedback/${f.id}`);
    await qc.invalidateQueries({ queryKey: key });
  };
  const d = q.data;
  const prevCount = d?.previous.reduce((s, p) => s + p.items.length, 0) ?? 0;
  return (
    <Card
      title={
        <h2 className="row" style={{ gap: 8 }}>
          <Lightbulb size={20} /> Lo que aprendimos
        </h2>
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>
        Lo que salió bien y lo que hay que mejorar la próxima (por ejemplo: «nos costó organizarnos con las compras»). Queda para los próximos campamentos.
      </p>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : null}
      {d ? (
        <>
          {d.items.length ? <FeedbackList items={d.items} onDelete={remove} /> : <p className="muted">Todavía nadie anotó nada en este campamento.</p>}
          {d.canAdd ? (
            <div className="feedback-form stack" id="camp-feedback-form">
              <div className="segmented" role="group" aria-label="Qué querés anotar">
                {(['mejorar', 'bien'] as Kind[]).map((k) => (
                  <button key={k} type="button" className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>
                    {KIND[k].label}
                  </button>
                ))}
              </div>
              <Textarea
                rows={2}
                maxLength={1000}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={kind === 'mejorar' ? 'Ej: nos costó organizarnos; la próxima, repartir las compras antes' : 'Ej: el fogón con las familias salió muy bien'}
                aria-label="Lo que aprendimos"
              />
              <div>
                <Button size="sm" loading={busy} disabled={!text.trim()} onClick={() => void add()} id="btn-feedback-add">
                  Anotar
                </Button>
              </div>
            </div>
          ) : null}
          {d.previous.length ? (
            <details className="feedback-prev" id="camp-feedback-previous">
              <summary>
                De campamentos anteriores ({prevCount} {prevCount === 1 ? 'cosa' : 'cosas'} en {d.previous.length} {d.previous.length === 1 ? 'campamento' : 'campamentos'})
              </summary>
              {d.previous.map((p) => (
                <div key={p.camp.id} className="feedback-prev-camp">
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <Link to={`/campamentos/${p.camp.id}`}>{p.camp.name}</Link>
                    <span className="muted">{campDates(p.camp.startDate, p.camp.endDate)}</span>
                    {p.camp.sameSite ? <Badge tone="info">Mismo lugar</Badge> : null}
                  </div>
                  <FeedbackList items={p.items} />
                </div>
              ))}
            </details>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}
