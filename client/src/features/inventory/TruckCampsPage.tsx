import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Truck } from 'lucide-react';
import { TRUCK_STAGES } from '@shared';
import { api } from '../../lib/api';
import { Badge, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/ui';
import { campDates } from '../camps/CampsPage';
import { InventoryTabs } from './InventoryTabs';
import { InventoryAlerts } from './ItemsPage';
import './inventory.css';

interface TruckCamp {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  lines: number;
  assigned: boolean;
  canWork: boolean;
  closed: string[];
}

/** Inventario → Camión: los campamentos con lista del camión (y aquellos donde uno está a cargo). */
export function TruckCampsPage() {
  const q = useQuery({ queryKey: ['camp-truck-list'], queryFn: () => api.get<TruckCamp[]>('/camps/truck/list') });
  return (
    <>
      <PageHeader title="Inventario" sub="Lo que el Grupo tiene, lo que se presta y lo que va en el camión a cada campamento." />
      <InventoryTabs value="camion" />
      <InventoryAlerts />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !q.data!.length ? (
        <Empty icon={<Truck />}>
          No hay campamentos con lista del camión. Se arma en cada campamento, en la pestaña <strong>Camión</strong>: qué va (mesas, tablones, caballetes…), quién está a cargo y
          los controles al cargar y descargar.
        </Empty>
      ) : (
        <Card>
          <div className="truck-camps">
            {q.data!.map((c) => (
              <Link key={c.id} to={`/campamentos/${c.id}/camion`} className="truck-camp">
                <div>
                  <strong>{c.name}</strong>
                  <div className="muted small">
                    {campDates(c.startDate, c.endDate)} · {c.lines === 1 ? '1 cosa' : `${c.lines} cosas`}
                  </div>
                </div>
                <div className="row" style={{ gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {c.assigned ? <Badge tone="info">Estás a cargo</Badge> : null}
                  {TRUCK_STAGES.map((s) => (
                    <Badge key={s.key} tone={c.closed.includes(s.key) ? 'ok' : 'neutral'}>
                      {s.short}
                      {c.closed.includes(s.key) ? ' ✓' : ''}
                    </Badge>
                  ))}
                </div>
              </Link>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}
