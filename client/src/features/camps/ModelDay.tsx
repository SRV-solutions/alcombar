import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { campModelDaySchema, DEFAULT_CAMP_MODEL_DAY, formatDate, type CampModelItem } from '@shared';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Button, ErrorBox, Input, Loading, Modal } from '../../components/ui';
import { EndTime } from '../../components/EndTime';
import { untilText } from '../../lib/timeRange';
import type { ModelDay } from './types';
import { ColorDot, momentStyle } from '../../components/MomentColors';

export const useModelDay = (enabled = true) => useQuery({ queryKey: ['camp-model-day'], queryFn: () => api.get<ModelDay>('/camps/model-day'), staleTime: 60_000, enabled });

interface Row {
  key: number;
  time: string;
  title: string;
  durationMin: string;
  firstDay: boolean;
  lastDay: boolean;
  color: string | null;
}
let seq = 0;
const toRow = (i: CampModelItem): Row => ({ key: ++seq, time: i.time, title: i.title, durationMin: i.durationMin?.toString() ?? '', firstDay: i.firstDay, lastDay: i.lastDay, color: i.color ?? null });

/**
 * El día modelo de los campamentos: los momentos que casi siempre están (diana, comidas, izado, arrío, celebración,
 * silencio) con su hora. Lo define Jefatura; cada unidad lo trae a su campamento con un toque. El primer día va solo
 * lo marcado para el primer día (el desayuno no) y desde la hora de concentración; el último, hasta la vuelta.
 */
export function ModelDayDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useModelDay();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data) setRows(q.data.items.map(toRow));
  }, [q.data]);
  const ro = !q.data?.canEdit;
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const save = async () => {
    const payload = { items: rows.map((r) => ({ time: r.time, title: r.title, durationMin: r.durationMin, firstDay: r.firstDay, lastDay: r.lastDay, color: r.color })) };
    const check = campModelDaySchema.safeParse(payload);
    if (!check.success) {
      toast.error(new Error(`Revisá los momentos: ${check.error.issues[0].message}`));
      return;
    }
    setBusy(true);
    try {
      qc.setQueryData(['camp-model-day'], await api.put<ModelDay>('/camps/model-day', payload));
      toast.ok('Día modelo guardado');
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Día modelo de los campamentos"
      wide
      onClose={onClose}
      footer={
        ro ? (
          <Button variant="secondary" onClick={onClose}>
            Cerrar
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancelar
            </Button>
            <Button loading={busy} onClick={save} id="btn-model-day-save">
              Guardar
            </Button>
          </>
        )
      }
    >
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : (
        <div className="stack">
          <p style={{ margin: 0 }}>
            Los momentos que casi siempre están en un día de campamento. Cada unidad los trae a su cronograma con «Traer el día modelo», y Jefatura los usa para armar
            la grilla del campamento del Grupo. <b>El primer día</b> van solo los marcados y desde la hora de concentración (el desayuno, por ejemplo, no); <b>el último</b>,
            solo los marcados y hasta la hora de vuelta.
          </p>
          {ro ? <div className="alert alert-info">Lo define Jefatura de Grupo. Cuando lo traés a tu campamento, ahí lo cambiás como quieras.</div> : null}
          {q.data?.updatedAt ? (
            <span className="muted">
              Última vez cambiado el {formatDate(q.data.updatedAt.slice(0, 10))}
              {q.data.updatedBy ? ` por ${q.data.updatedBy}` : ''}.
            </span>
          ) : null}
          <div className="table-wrap">
            <table className="table model-day">
              <thead>
                <tr>
                  <th>Hora</th>
                  <th>Momento</th>
                  <th>Hasta</th>
                  <th className="check-cell">1.er día</th>
                  <th className="check-cell">Último día</th>
                  <th className="check-cell">Color</th>
                  {ro ? null : <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td>{ro ? r.time : <Input type="time" value={r.time} onChange={(e) => update(r.key, { time: e.target.value })} aria-label="Hora" />}</td>
                    <td>{ro ? r.title : <Input value={r.title} onChange={(e) => update(r.key, { title: e.target.value })} aria-label="Momento" maxLength={120} />}</td>
                    <td>
                      {ro ? untilText(r.time, r.durationMin) : <EndTime start={r.time} durationMin={r.durationMin} onChange={(v) => update(r.key, { durationMin: v })} compact label="Hasta" />}
                    </td>
                    <td className="check-cell">
                      <input type="checkbox" disabled={ro} checked={r.firstDay} onChange={(e) => update(r.key, { firstDay: e.target.checked })} aria-label={`${r.title}: va el primer día`} />
                    </td>
                    <td className="check-cell">
                      <input type="checkbox" disabled={ro} checked={r.lastDay} onChange={(e) => update(r.key, { lastDay: e.target.checked })} aria-label={`${r.title}: va el último día`} />
                    </td>
                    <td className="check-cell">
                      {ro ? <span className={`mc-dot${r.color ? '' : ' empty'}`} style={momentStyle(r.color)} title={r.color ?? 'Sin color'} /> : <ColorDot value={r.color} onChange={(k) => update(r.key, { color: k })} label={`Color de ${r.title || 'este momento'}`} />}
                    </td>
                    {ro ? null : (
                      <td className="num">
                        <Button variant="ghost" size="sm" aria-label={`Quitar ${r.title}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                          <Trash2 />
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {ro ? null : (
            <div className="row">
              <Button variant="secondary" size="sm" onClick={() => setRows((rs) => [...rs, { key: ++seq, time: '', title: '', durationMin: '', firstDay: true, lastDay: true, color: null }])}>
                <Plus /> Agregar momento
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setRows(DEFAULT_CAMP_MODEL_DAY.map(toRow))} title="Vuelve al día modelo de Tandil 2025 y Villa General Belgrano 2026">
                <RotateCcw /> Volver al de fábrica
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
