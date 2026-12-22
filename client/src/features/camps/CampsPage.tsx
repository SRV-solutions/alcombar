import { Fragment, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { CalendarClock, Car, MapPin, Plus } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CAMP_STATUS_LABELS, CAMP_TYPE_LABELS, CAMP_TYPES, campNights, campSchema, defaultFieldChief, formatDate, hasProgramWoodBadge, type CampInput, type CampStatus } from '@shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { applyServerErrors } from '../../lib/forms';
import { adultName, useAdults, useUnits } from '../../lib/queries';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, Checkbox, Empty, ErrorBox, Field, Input, LinkButton, Loading, Modal, PageHeader, Select, Textarea, UnitBadge, type Tone } from '../../components/ui';
import { ModelDayDialog } from './ModelDay';
import { SupportVehicleDialog } from './SupportVehicle';
import type { CampDetail, CampListItem, CampSiteRow } from './types';
import '../accounting/accounting.css';
import './camps.css';

export const CAMP_STATUS_TONE: Record<CampStatus, Tone> = { borrador: 'neutral', aprobado: 'info', realizado: 'warn', rendido: 'ok' };

export const campDates = (start: string, end: string) => (start === end ? formatDate(start) : `${formatDate(start)} al ${formatDate(end)}`);

export const useCampSites = () => useQuery({ queryKey: ['camp-sites'], queryFn: () => api.get<CampSiteRow[]>('/camps/sites'), staleTime: 30_000 });

export function CampsPage() {
  const { unitsWith } = useAuth();
  const navigate = useNavigate();
  // 0 = todos los años (por defecto: se ven todos, separados por año)
  const [year, setYear] = useState(0);
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [modelDay, setModelDay] = useState(false);
  const [vehicle, setVehicle] = useState(false);
  // En vivo: si Jefatura cambia el campamento del Grupo, los de las unidades se ven actualizados sin recargar
  const q = useQuery({
    queryKey: ['camps', 'all', status],
    queryFn: () => api.get<CampListItem[]>(`/camps${qs({ status })}`),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const createUnits = unitsWith('camps', 'create');
  const canCreate = createUnits === 'all' || createUnits.length > 0;
  const current = new Date().getFullYear();
  const yearOf = (c: CampListItem) => Number(c.startDate.slice(0, 4));
  // Los años que tienen campamentos (y el actual), del más nuevo al más viejo
  const years = [...new Set([current, ...(q.data ?? []).map(yearOf)])].sort((a, b) => b - a);
  const rows = (q.data ?? []).filter((c) => !year || yearOf(c) === year);
  const groups: { year: number; camps: CampListItem[] }[] = [];
  for (const c of rows) {
    const y = yearOf(c);
    const last = groups[groups.length - 1];
    if (last && last.year === y) last.camps.push(c);
    else groups.push({ year: y, camps: [c] });
  }
  return (
    <>
      <PageHeader
        title="Campamentos y salidas"
        sub="Inscripción, legajo, presupuesto por rubro, rendición y logística de cada campamento, acantonamiento o salida."
        actions={
          <>
            <Button variant="secondary" id="btn-model-day" onClick={() => setModelDay(true)} title="Los momentos que casi siempre están en un día de campamento">
              <CalendarClock /> Día modelo
            </Button>
            <Button variant="secondary" id="btn-support-vehicle" onClick={() => setVehicle(true)} title="Los autos de apoyo que salen en los permisos de acampe">
              <Car /> Autos de apoyo
            </Button>
            <LinkButton to="/campamentos/lugares" variant="secondary">
              <MapPin /> Lugares de acampe
            </LinkButton>
            {canCreate ? (
              <Button onClick={() => setCreating(true)} id="btn-new-camp">
                <Plus /> Nuevo campamento
              </Button>
            ) : null}
          </>
        }
      />
      <div className="toolbar">
        <Select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Año" id="camps-year">
          <option value={0}>Todos los años</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado">
          <option value="">Todos los estados</option>
          {Object.entries(CAMP_STATUS_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </div>
      <Card bodyClass="table-wrap">
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <div className="card-body">
            <ErrorBox error={q.error} />
          </div>
        ) : !rows.length ? (
          <Empty>{year ? `No hay campamentos ni salidas en ${year}.` : 'Todavía no hay campamentos ni salidas.'}</Empty>
        ) : (
          <table className="table" id="camps-table">
            <thead>
              <tr>
                <th>Campamento</th>
                <th>Fechas</th>
                <th className="camp-col">Unidades</th>
                <th className="camp-col">Lugar</th>
                <th className="num camp-col">Inscriptos</th>
                <th className="camp-col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.year}>
                  <tr className="camp-year-row" aria-label={`Año ${g.year}`}>
                    <td colSpan={6}>
                      <span className="camp-year">{g.year}</span>
                      <span className="muted camp-year-count">{g.camps.length === 1 ? '1 campamento o salida' : `${g.camps.length} campamentos y salidas`}</span>
                    </td>
                  </tr>
                  {g.camps.map((c) => {
                    const units = c.units.length ? c.units.map((u) => <UnitBadge key={u.id} unit={u} short />) : <Badge tone="bordo">Grupo</Badge>;
                    const status = <Badge tone={CAMP_STATUS_TONE[c.status]}>{CAMP_STATUS_LABELS[c.status]}</Badge>;
                    return (
                      <tr key={c.id} className="clickable" onClick={() => navigate(`/campamentos/${c.id}`)}>
                        <td>
                          <strong>{c.name}</strong>
                          <div className="muted">
                            {CAMP_TYPE_LABELS[c.type]}
                            {c.parentCampId ? ' · sigue al del Grupo' : ''}
                            {c.responsible ? ` · ${adultName(c.responsible)}` : ''}
                          </div>
                          {/* En el celular: unidades y estado debajo del nombre (las columnas no entran) */}
                          <div className="row camp-mini" style={{ gap: 4 }}>
                            {units}
                            {status}
                          </div>
                        </td>
                        <td className="nowrap">
                          {campDates(c.startDate, c.endDate)}
                          <div className="muted">{c.nights === 1 ? '1 noche' : `${c.nights} noches`}</div>
                        </td>
                        <td className="camp-col">
                          <div className="row" style={{ gap: 4 }}>
                            {units}
                          </div>
                        </td>
                        <td className="camp-col">{c.place ?? <span className="muted">—</span>}</td>
                        <td className="num nowrap camp-col">
                          {c.enrolled.members}
                          {c.enrolled.adults ? <span className="muted"> + {c.enrolled.adults} ad.</span> : null}
                        </td>
                        <td className="camp-col">{status}</td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {creating ? <CampDialog onClose={() => setCreating(false)} onSaved={(id) => navigate(`/campamentos/${id}`)} /> : null}
      {modelDay ? <ModelDayDialog onClose={() => setModelDay(false)} /> : null}
      {vehicle ? <SupportVehicleDialog onClose={() => setVehicle(false)} /> : null}
    </>
  );
}

/** Todos los campos del campamento (el PUT reemplaza todo: logística incluida). */
export function campToInput(c: CampDetail): CampInput {
  return {
    name: c.name,
    type: c.type,
    ownerUnitId: c.ownerUnitId ?? '',
    unitIds: c.units.map((u) => u.id).filter((id) => id !== c.ownerUnitId),
    startDate: c.startDate,
    endDate: c.endDate,
    campSiteId: c.campSiteId ?? '',
    place: c.place ?? '',
    responsibleAdultId: c.responsibleAdultId ?? '',
    cost: c.cost,
    description: c.description ?? '',
    transportCompany: c.transportCompany ?? '',
    transportContact: c.transportContact ?? '',
    transportSchedule: c.transportSchedule ?? '',
    transportNotes: c.transportNotes ?? '',
    materials: c.materials ?? '',
    parentCampId: c.parentCampId ?? '',
    paidByFund: c.paidByFund,
  };
}

export function CampDialog({ camp, onClose, onSaved }: { camp?: CampDetail; onClose: () => void; onSaved?: (id: string) => void }) {
  const toast = useToast();
  const { unitsWith } = useAuth();
  const units = useUnits();
  const adults = useAdults();
  const sites = useCampSites();
  const allowed = unitsWith('camps', camp ? 'edit' : 'create');
  const ownerOptions = (units.data ?? []).filter((u) => u.active && (allowed === 'all' || allowed.includes(u.id) || u.id === camp?.ownerUnitId));
  const { register, handleSubmit, formState, setError, watch, setValue } = useForm<CampInput>({
    resolver: zodResolver(campSchema),
    defaultValues: camp
      ? campToInput(camp)
      : {
          name: '',
          type: 'campamento',
          ownerUnitId: allowed === 'all' ? '' : allowed[0] ?? '',
          unitIds: [],
          startDate: '',
          endDate: '',
          campSiteId: '',
          place: '',
          responsibleAdultId: '',
          cost: 0,
          description: '',
          transportCompany: '',
          transportContact: '',
          transportSchedule: '',
          transportNotes: '',
          materials: '',
          parentCampId: '',
          paidByFund: false,
        },
  });
  const e = formState.errors;
  const owner = watch('ownerUnitId');
  const unitIds = watch('unitIds') ?? [];
  const start = watch('startDate');
  const end = watch('endDate');
  const siteId = watch('campSiteId');
  const parentId = watch('parentCampId');
  const paidByFund = watch('paidByFund');
  // Campamentos del Grupo (sin unidad) de ese año y el siguiente, para colgar de uno el de la unidad
  const parentYear = Number((start || camp?.startDate || new Date().toISOString()).slice(0, 4));
  const groupCamps = useQuery({
    queryKey: ['camps-group', parentYear],
    queryFn: async () => (await Promise.all([parentYear - 1, parentYear].map((y) => api.get<CampListItem[]>(`/camps${qs({ year: y })}`)))).flat().filter((x) => !x.ownerUnit && !x.parentCampId && x.id !== camp?.id),
    staleTime: 30_000,
  });
  const parent = groupCamps.data?.find((x) => x.id === parentId);
  const nights = start && end && end >= start ? campNights(start, end) : null;
  // Jefe/a de Campo: en un campamento nuevo se propone la máxima autoridad de quien organiza (Jefe/a de Unidad, o de
  // Grupo si es de Grupo) mientras no se haya elegido a otra persona a mano. Siempre se puede cambiar.
  const chiefId = watch('responsibleAdultId');
  const chiefTouched = !!formState.dirtyFields.responsibleAdultId;
  const suggested = defaultFieldChief((adults.data ?? []).filter((a) => a.status !== 'baja'), owner || null);
  useEffect(() => {
    if (camp || chiefTouched || !adults.data) return;
    setValue('responsibleAdultId', suggested?.id ?? '');
  }, [camp, chiefTouched, adults.data, suggested?.id, setValue]);
  const chief = adults.data?.find((a) => a.id === chiefId);
  const chiefLacksBadge = !!chief && !hasProgramWoodBadge((chief.courses ?? []).map((c) => ({ name: c.course?.name ?? '' })));
  const onSubmit = handleSubmit(async (v) => {
    try {
      const saved = camp ? await api.put<{ id: string }>(`/camps/${camp.id}`, v) : await api.post<{ id: string }>('/camps', v);
      toast.ok(camp ? 'Campamento actualizado' : 'Campamento creado (en borrador)');
      onSaved?.(saved.id);
      onClose();
    } catch (err) {
      if (!applyServerErrors(err, setError)) toast.error(err);
    }
  });
  return (
    <Modal
      title={camp ? 'Editar campamento' : 'Nuevo campamento o salida'}
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={formState.isSubmitting} onClick={onSubmit}>
            Guardar
          </Button>
        </>
      }
    >
      <form className="form-grid" onSubmit={onSubmit} noValidate id="camp-form">
        <Field label="Nombre" required full error={e.name?.message}>
          <Input {...register('name')} invalid={!!e.name} placeholder="Ej: Campamento de verano de la Tropa" />
        </Field>
        <Field label="Tipo" required>
          <Select {...register('type')}>
            {CAMP_TYPES.map((t) => (
              <option key={t} value={t}>
                {CAMP_TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Unidad organizadora" error={e.ownerUnitId?.message} hint="Sin unidad = campamento de Grupo">
          <Select {...register('ownerUnitId')}>
            {allowed === 'all' || camp?.ownerUnitId === null ? <option value="">Grupo (todas las unidades)</option> : null}
            {ownerOptions.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Otras unidades que participan" full>
          <div className="row" style={{ gap: 6 }}>
            {(units.data ?? [])
              .filter((u) => u.active && u.id !== owner)
              .map((u) => {
                const on = unitIds.includes(u.id);
                return (
                  <button
                    key={u.id}
                    type="button"
                    className={`month-chip ${on ? 'on' : ''}`}
                    aria-pressed={on}
                    onClick={() => setValue('unitIds', on ? unitIds.filter((x) => x !== u.id) : [...unitIds, u.id])}
                  >
                    {u.name}
                  </button>
                );
              })}
          </div>
        </Field>
        {owner && groupCamps.data?.length ? (
          <Field label="Es parte del campamento del Grupo" full hint="Para el campamento anual: la grilla común (servicios y momentos de todos) que arma Jefatura aparece en el cronograma de la unidad.">
            <Select {...register('parentCampId')}>
              <option value="">No, es un campamento de la unidad</option>
              {groupCamps.data.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({campDates(g.startDate, g.endDate)})
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {parent && !camp && !start ? (
          <div className="full">
            <Button variant="ghost" size="sm" onClick={() => {
              setValue('startDate', parent.startDate);
              setValue('endDate', parent.endDate);
            }}>
              Usar las fechas del campamento del Grupo
            </Button>
          </div>
        ) : null}
        <Field label="Desde" required error={e.startDate?.message}>
          <Input type="date" {...register('startDate')} invalid={!!e.startDate} />
        </Field>
        <Field label="Hasta" required error={e.endDate?.message} hint={nights !== null ? `${nights} ${nights === 1 ? 'noche' : 'noches'}` : undefined}>
          <Input type="date" {...register('endDate')} invalid={!!e.endDate} />
        </Field>
        <Field label="Lugar de acampe (catálogo)">
          <Select {...register('campSiteId')}>
            <option value="">— Otro lugar —</option>
            {sites.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.location ? ` (${s.location})` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={siteId ? 'Detalle del lugar (opcional)' : 'Lugar'} error={e.place?.message}>
          <Input {...register('place')} placeholder="Ej: Parque Pereyra Iraola" />
        </Field>
        <Field
          label="Jefe/a de Campo"
          hint={
            !camp && suggested && chiefId === suggested.id
              ? `Se propone a quien es ${owner ? 'Jefe/a de la Unidad' : 'Jefe/a de Grupo'}. Lo podés cambiar.`
              : !camp && !suggested && adults.data
                ? `No hay ${owner ? 'Jefe/a de Unidad' : 'Jefe/a de Grupo'} con cargo este año: elegilo a mano.`
                : undefined
          }
        >
          <Select {...register('responsibleAdultId')}>
            <option value="">—</option>
            {adults.data
              ?.filter((a) => a.status !== 'baja' || a.id === camp?.responsibleAdultId)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {adultName(a)}
                </option>
              ))}
          </Select>
        </Field>
        {chiefLacksBadge ? (
          <div className="alert alert-warn full" role="alert">
            <strong>{adultName(chief)}</strong> no tiene registrada la Insignia de Madera en Programa, que es requisito para ser Jefe/a de Campo. Podés guardarlo igual, pero revisalo (o cargale la formación en su ficha si ya la tiene).
          </div>
        ) : null}
        {owner ? (
          <Field label="¿Quién lo paga?" error={e.paidByFund?.message}>
            <Checkbox
              label="Lo paga el fondo de programa de la unidad (a los chicos no se les cobra)"
              {...register('paidByFund', { onChange: (ev) => ev.target.checked && setValue('cost', 0) })}
            />
          </Field>
        ) : null}
        {camp?.feePlan ? (
          <Field label="Costo por protagonista" hint="Con cuotas, el precio lo pone Administración en «Inscripción y legajo» → «Precio y cuotas del campamento»">
            <Input value={`$ ${camp.feePlan.cost.toLocaleString('es-AR')}`} disabled readOnly />
          </Field>
        ) : !paidByFund || !owner ? (
          <Field label="Costo por protagonista" error={e.cost?.message} hint="Se carga como cargo en la cuenta de cada inscripto">
            <Input type="number" step="0.01" min="0" {...register('cost')} invalid={!!e.cost} />
          </Field>
        ) : null}
        <Field label="Descripción / objetivos" full>
          <Textarea rows={3} {...register('description')} />
        </Field>
      </form>
    </Modal>
  );
}
