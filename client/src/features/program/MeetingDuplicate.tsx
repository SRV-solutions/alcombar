import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { formatDate } from '@shared';
import { api, ApiError, qs } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Button, Field, Input, Modal } from '../../components/ui';
import type { MeetingResponse } from './types';

/** «Sábado 13 de diciembre» */
export const longDay = (isoDate: string) => {
  const s = new Date(`${isoDate}T12:00:00Z`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const t = s.replace(',', '');
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const plusDays = (isoDate: string, n: number) => {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const isIso = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/**
 * Duplicar el programa de un día a otra fecha de la misma unidad: los mismos momentos, con sus horarios, fichas,
 * responsables, notas, materiales y colores. Si la otra fecha ya tiene programa, avisa que lo reemplaza.
 */
export function DuplicateMeetingDialog({
  unitId,
  unitName,
  from,
  count,
  payload,
  onClose,
  onDone,
}: {
  unitId: string;
  unitName: string;
  from: string;
  count: number;
  /** Lo que se guarda en la fecha nueva (lo mismo que hay ahora, con la otra fecha). */
  payload: (to: string) => unknown;
  onClose: () => void;
  onDone: (to: string) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [to, setTo] = useState(() => plusDays(from, 7));
  const [busy, setBusy] = useState(false);
  const valid = isIso(to) && to !== from;
  const target = useQuery({
    queryKey: ['program-meeting', unitId, to],
    queryFn: () => api.get<MeetingResponse>(`/program/meetings${qs({ unitId, date: to })}`),
    enabled: valid,
  });
  const existing = valid ? target.data?.program ?? null : null;
  const camp = valid ? target.data?.camps?.[0] ?? null : null;
  const go = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      await api.put('/program/meetings', payload(to));
      toast.ok(`Programa copiado al ${longDay(to).toLowerCase()}`);
      await qc.invalidateQueries({ queryKey: ['program-meeting', unitId, to] });
      void qc.invalidateQueries({ queryKey: ['program-meeting-dates', unitId] });
      onDone(to);
    } catch (e) {
      if (e instanceof ApiError && e.details) toast.error(`${e.message}: ${Object.values(e.details)[0]}`);
      else toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Duplicar el programa"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button id="btn-duplicate-go" loading={busy} disabled={!valid || target.isLoading} onClick={() => void go()} variant={existing ? 'danger' : 'primary'}>
            <Copy /> {existing ? 'Reemplazar y copiar' : 'Duplicar'}
          </Button>
        </>
      }
    >
      <div className="stack" id="duplicate-dialog">
        <p className="muted" style={{ margin: 0 }}>
          Copia {count === 1 ? 'el momento' : `los ${count} momentos`} del {longDay(from).toLowerCase()} de {unitName} (horarios, fichas, responsables, notas y colores) a otra fecha. Después lo
          cambiás tranquilo: cada día queda por separado.
        </p>
        <Field label="A qué fecha" hint={valid ? longDay(to) : to === from ? 'Elegí otra fecha' : undefined}>
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Fecha a la que se copia" style={{ width: 'auto' }} />
        </Field>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {[7, 14, 21].map((n) => (
            <Button key={n} size="sm" variant={to === plusDays(from, n) ? 'secondary' : 'ghost'} onClick={() => setTo(plusDays(from, n))}>
              {['Una semana', 'Dos semanas', 'Tres semanas'][n / 7 - 1]} después ({formatDate(plusDays(from, n)).slice(0, 5)})
            </Button>
          ))}
        </div>
        {existing ? (
          <div className="alert alert-warn" style={{ margin: 0 }} id="duplicate-existing">
            El {longDay(to).toLowerCase()} ya tiene un programa con {existing.items.length} {existing.items.length === 1 ? 'momento' : 'momentos'}: se reemplaza por este.
          </div>
        ) : null}
        {camp ? (
          <div className="alert alert-info" style={{ margin: 0 }}>
            Ese día es parte de «{camp.name}»: queda como el cronograma de ese día del campamento.
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
