import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Plus } from 'lucide-react';
import { formatDate } from '@shared';
import { api } from '../../lib/api';
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageHeader } from '../../components/ui';
import { MinuteDialog } from '../library/Dialogs';
import type { CouncilRow } from './types';
import './council.css';

/** Los Consejos de Grupo: cada uno es un acta. Desde acá se entra a la mesa (lista, quórum y votaciones). */
export function CouncilListPage() {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: ['council', 'list'], queryFn: () => api.get<{ canManage: boolean; canCreateMinute: boolean; councils: CouncilRow[] }>('/council') });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const { councils, canManage, canCreateMinute } = q.data!;
  const live = councils.find((c) => c.sessionStatus === 'abierta');
  return (
    <>
      <PageHeader
        title="Consejo de Grupo"
        sub="Lista, quórum y votaciones de cada Consejo. Cada Consejo es su acta."
        actions={
          canManage && canCreateMinute ? (
            <Button onClick={() => setCreating(true)} id="cv-new-council">
              <Plus /> Nuevo Consejo
            </Button>
          ) : null
        }
      />
      {live ? (
        <Link to={`/consejo/mesa/${live.id}`} className="alert alert-info cv-live-banner">
          <strong>Consejo en curso:</strong> {live.title} ({formatDate(live.date)}). Ir a la mesa <ChevronRight size={16} />
        </Link>
      ) : null}
      <Card bodyClass="">
        {councils.length ? (
          <ul className="list-plain cv-list" id="cv-list">
            {councils.map((c) => (
              <li key={c.id}>
                <Link to={`/consejo/mesa/${c.id}`}>
                  <span className="cv-list-date">{formatDate(c.date)}</span>
                  <span className="cv-list-main">
                    <strong>{c.title}</strong>
                    <span className="muted">
                      Acta N° {c.number}/{c.year} · {c.present ? `${c.present} presentes` : 'sin lista'}
                      {c.votes ? ` · ${c.votes} ${c.votes === 1 ? 'votación' : 'votaciones'}` : ''}
                    </span>
                  </span>
                  {c.sessionStatus === 'abierta' ? <Badge tone="ok">En curso</Badge> : c.sessionStatus === 'cerrada' ? <Badge>Terminado</Badge> : null}
                  <ChevronRight className="muted" size={18} />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            Todavía no hay Consejos. {canManage && canCreateMinute ? 'Tocá «Nuevo Consejo»: se crea su acta y desde ahí tomás lista y abrís las votaciones.' : 'Los arma la Jefatura de Grupo.'}
          </Empty>
        )}
      </Card>
      {creating ? <MinuteDialog onClose={() => setCreating(false)} onSaved={(id) => navigate(`/consejo/mesa/${id}`)} /> : null}
    </>
  );
}
