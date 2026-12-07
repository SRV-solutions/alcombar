import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarPlus, Download, FileText, LayoutGrid, List, Pencil, Users } from 'lucide-react';
import { campDayMinute, sameMoment } from '@shared';
import { adultName } from '../../lib/queries';
import { Badge, Card, Empty, UnitBadge } from '../../components/ui';
import { SheetStatusBadge } from '../program/common';
import { durationText, endOf, untilText } from '../../lib/timeRange';
import { CampGridCard } from './CampGridCard';
import { CampSchedule } from './CampSchedule';
import { momentStyle } from '../../components/MomentColors';
import type { CampDetail, CampProgramItem, GridDay } from './types';

/** Fechas ISO entre dos días, inclusive. */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d <= end && out.length < 62) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
const longDate = (iso: string) => {
  const s = new Date(`${iso}T12:00:00Z`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function Item({ i, canView }: { i: CampProgramItem; canView: boolean }) {
  const color = momentStyle(i.color);
  const meta = [i.responsible ? `A cargo: ${adultName(i.responsible)}` : i.responsibleText ? `A cargo: ${i.responsibleText}` : null, i.durationMin ? `${durationText(i.durationMin)}${(endOf(i.time, i.durationMin)?.days ?? 0) > 0 ? ` (hasta ${untilText(i.time, i.durationMin)})` : ''}` : null, i.notes, i.materials ? `Materiales: ${i.materials}` : null].filter(Boolean);
  return (
    <li className={`camp-item${color ? ' mc colored' : ''}`} style={color}>
      <span className="time">{i.time ?? ''}</span>
      <div className="what">
        {i.sheet ? (
          <span className="sheet">
            <FileText aria-hidden />
            {canView ? <Link to={`/programa/fichas/${i.sheet.id}`}>{i.sheet.name}</Link> : i.sheet.name}
            <span className="code">{i.sheet.code}</span>
          </span>
        ) : (
          <span className="title">{i.title}</span>
        )}
        {i.sheet && i.title && i.title !== i.sheet.name ? <span className="muted"> · {i.title}</span> : null}
        {meta.length ? <div className="meta">{meta.join(' · ')}</div> : null}
      </div>
    </li>
  );
}

/** Un momento de la grilla común del Grupo: fijo, para todos. */
function GridItem({ i }: { i: GridDay['items'][number] }) {
  return (
    <li className={`camp-item grid${i.color ? ' mc colored' : ''}`} style={momentStyle(i.color)}>
      <span className="time">{i.time}</span>
      <div className="what">
        <span className="title">{i.title}</span> <span className="grid-tag">Todos</span>
      </div>
    </li>
  );
}
const minuteOf = (t: string | null) => (t ? campDayMinute(t) : 9999);

/** Cómo se ve el cronograma: en grilla (un día al lado del otro) o en lista. Se recuerda en este dispositivo. */
const VIEW_KEY = 'alconbar.cronograma.vista';
function useScheduleView() {
  const [view, setView] = useState<'grilla' | 'lista'>(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(VIEW_KEY) : null;
    if (saved === 'grilla' || saved === 'lista') return saved;
    return typeof window !== 'undefined' && window.innerWidth < 700 ? 'lista' : 'grilla';
  });
  const change = (v: 'grilla' | 'lista') => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* sin almacenamiento: queda para esta vez */
    }
  };
  return [view, change] as const;
}

/**
 * Programa y cronograma del campamento. Cada día es el programa del día de la unidad (el mismo de "Programa del
 * sábado"): se arma con ese editor y las fichas quedan enlazadas, sin cargar nada dos veces.
 */
export function CampProgramTab({ c, refetch }: { c: CampDetail; refetch: () => unknown }) {
  const p = c.program;
  const dates = datesBetween(c.startDate, c.endDate);
  const multi = p.units.length > 1;
  const units = [...p.units].sort((a, b) => Number(b.unit.id === c.ownerUnitId) - Number(a.unit.id === c.ownerUnitId));
  const isGroupCamp = !c.ownerUnitId;
  const gridOf = (date: string) => p.grid.days.find((g) => g.date === date) ?? null;
  const [view, setView] = useScheduleView();

  return (
    <div className="stack">
      {c.description || c.materials ? (
        <Card title="Propuesta y objetivos">
          {c.description ? <div className="camp-pre">{c.description}</div> : null}
          {c.materials ? (
            <>
              <h4 className="camp-sub">Materiales</h4>
              <div className="camp-pre">{c.materials}</div>
            </>
          ) : null}
        </Card>
      ) : null}

      {isGroupCamp ? <CampGridCard c={c} refetch={refetch} /> : null}
      {!isGroupCamp && c.parentCamp ? (
        <div className="alert alert-info">
          <Users size={16} /> Este campamento es parte de <Link to={`/campamentos/${c.parentCamp.id}?tab=programa`}>«{c.parentCamp.name}»</Link>: los momentos marcados «Todos» y el servicio
          de cada día son de la grilla común que arma Jefatura. Tu unidad completa sus actividades alrededor.
        </div>
      ) : null}

      <Card
        title="Cronograma"
        actions={
          <div className="view-toggle no-print" role="group" aria-label="Cómo ver el cronograma">
            <button type="button" className={view === 'grilla' ? 'on' : ''} aria-pressed={view === 'grilla'} onClick={() => setView('grilla')} id="btn-view-grid">
              <LayoutGrid /> Grilla
            </button>
            <button type="button" className={view === 'lista' ? 'on' : ''} aria-pressed={view === 'lista'} onClick={() => setView('lista')} id="btn-view-list">
              <List /> Lista
            </button>
          </div>
        }
      >
        {view === 'grilla' && (units.length || isGroupCamp) ? (
          <CampSchedule c={c} refetch={refetch} />
        ) : !units.length && !p.grid.days.length ? (
          <Empty>
            {isGroupCamp
              ? 'Cuando cada unidad arme su campamento dentro de este (en «Datos»), su cronograma aparece acá.'
              : 'Elegí qué unidad organiza el campamento (en «Editar») para armar el cronograma.'}
          </Empty>
        ) : (
          <div className="camp-days">
            {dates.map((date) => (
              <section key={date} className="camp-day">
                <h3>{longDate(date)}</h3>
                {gridOf(date)?.serviceLabel || gridOf(date)?.theme ? (
                  <div className="camp-day-grid">
                    {gridOf(date)?.serviceLabel ? <span className="gd-service">Servicio: {gridOf(date)!.serviceLabel}</span> : null}
                    {gridOf(date)?.theme ? <span className="gd-theme">{gridOf(date)!.theme}</span> : null}
                  </div>
                ) : null}
                {!units.length && gridOf(date)?.items.length ? (
                  <ol className="camp-items">
                    {gridOf(date)!.items.map((g) => (
                      <GridItem key={`${g.time}-${g.title}`} i={g} />
                    ))}
                  </ol>
                ) : null}
                {units.map(({ unit, canView, canEdit }) => {
                  const day = p.days.find((d) => d.date === date && d.unitId === unit.id);
                  const g = gridOf(date);
                  // Lo del Grupo que la unidad no tiene ya cargado a la misma hora, intercalado por hora
                  const gridItems = (g?.items ?? []).filter((x) => !(day?.items ?? []).some((i) => sameMoment({ time: i.time, title: i.title ?? i.sheet?.name ?? null }, x)));
                  const merged = [
                    ...gridItems.map((x) => ({ kind: 'g' as const, x, m: minuteOf(x.time) })),
                    ...(day?.items ?? []).map((x) => ({ kind: 'u' as const, x, m: minuteOf(x.time) })),
                  ].sort((a, b) => a.m - b.m);
                  if (!day && !canEdit && multi) return null;
                  return (
                    <div key={unit.id} className="camp-day-unit">
                      {multi ? <UnitBadge unit={unit} short /> : null}
                      {merged.length ? (
                        <ol className="camp-items">
                          {merged.map((e) => (e.kind === 'g' ? <GridItem key={`g-${e.x.time}-${e.x.title}`} i={e.x} /> : <Item key={e.x.id} i={e.x} canView={canView} />))}
                        </ol>
                      ) : (
                        <p className="muted camp-empty">Todavía no hay cronograma para este día.</p>
                      )}
                      {day?.notes ? <p className="muted camp-day-notes">{day.notes}</p> : null}
                      {canEdit ? (
                        <Link className="btn btn-ghost btn-sm no-print" to={`/programa/sabado?unitId=${unit.id}&date=${date}&campamento=${c.id}`}>
                          {day ? <Pencil /> : <CalendarPlus />} {day ? 'Editar este día' : 'Armar el cronograma'}
                        </Link>
                      ) : null}
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </Card>

      <Card title={`Fichas del campamento (${p.sheets.length})`}>
        {!p.sheets.length ? (
          <Empty>No hay fichas con fecha dentro del campamento ni enlazadas al cronograma.</Empty>
        ) : (
          <ul className="camp-sheets">
            {p.sheets.map((s) => (
              <li key={s.id}>
                <div className="name">
                  {s.canView ? <Link to={`/programa/fichas/${s.id}`}>{s.name}</Link> : s.name}
                  <span className="code">{s.code}</span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <SheetStatusBadge status={s.status} />
                  {!s.inSchedule ? <Badge tone="warn">Fuera del cronograma</Badge> : null}
                  {s.canView ? (
                    <Link className="btn btn-ghost btn-sm" to={`/programa/fichas/${s.id}/imprimir?descargar=1`} title="Descargar la ficha en PDF">
                      <Download /> PDF
                    </Link>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
