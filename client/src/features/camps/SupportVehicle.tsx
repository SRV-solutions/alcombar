import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus, Trash2 } from 'lucide-react';
import { campSupportCarsSchema, formatDate, type CampSupportCar } from '@shared';
import { api } from '../../lib/api';
import { applyServerErrors } from '../../lib/forms';
import { useToast } from '../../lib/toast';
import { Button, ErrorBox, Field, Input, Loading, Modal } from '../../components/ui';

export type SupportVehicles = { cars: CampSupportCar[]; updatedAt: string | null; updatedBy: string | null; canEdit: boolean };
type Car = { vehicle: string; vehiclePlate: string; vehicleBrand: string; vehicleModel: string; proposed: boolean };
type Form = { cars: Car[] };
const EMPTY: Car = { vehicle: '', vehiclePlate: '', vehicleBrand: '', vehicleModel: '', proposed: true };

export const useSupportVehicle = (enabled = true) =>
  useQuery({ queryKey: ['camp-support-vehicle'], queryFn: () => api.get<SupportVehicles>('/camps/support-vehicle'), staleTime: 60_000, enabled });

/** «Vehículo propio · Marca Modelo · AA 000 AA» en una línea, o null si no está cargado. */
export function vehicleLine(v: Partial<Record<'vehicle' | 'vehiclePlate' | 'vehicleBrand' | 'vehicleModel', string | null | undefined>>) {
  const parts = [v.vehicle, [v.vehicleBrand, v.vehicleModel].filter(Boolean).join(' '), v.vehiclePlate].map((x) => (x ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * Los autos de apoyo del Grupo, con los mismos datos que pide el Permiso de Acampe. Los carga Jefatura; los marcados
 * salen propuestos en cada permiso nuevo (el primero en la planilla, los demás en la hoja anexa) y en cada
 * campamento se pueden sacar, cambiar o sumar otros.
 */
export function SupportVehicleDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useSupportVehicle();
  const { register, control, handleSubmit, reset, setError, formState } = useForm<Form>({ resolver: zodResolver(campSupportCarsSchema) as never, defaultValues: { cars: [] } });
  const cars = useFieldArray({ control, name: 'cars' });
  useEffect(() => {
    if (q.data)
      reset({
        cars: q.data.cars.length
          ? q.data.cars.map((c) => ({ vehicle: c.vehicle ?? '', vehiclePlate: c.vehiclePlate ?? '', vehicleBrand: c.vehicleBrand ?? '', vehicleModel: c.vehicleModel ?? '', proposed: c.proposed }))
          : [EMPTY],
      });
  }, [q.data, reset]);
  const ro = !q.data?.canEdit;
  const e = formState.errors.cars;
  const save = handleSubmit(async (v) => {
    try {
      qc.setQueryData(['camp-support-vehicle'], await api.put<SupportVehicles>('/camps/support-vehicle', v));
      toast.ok('Autos de apoyo guardados');
      onClose();
    } catch (err) {
      if (!applyServerErrors(err, setError)) toast.error(err);
    }
  });
  const f = (i: number, name: Exclude<keyof Car, 'proposed'>, label: string, placeholder?: string) => (
    <Field label={label} error={e?.[i]?.[name]?.message}>
      <Input placeholder={placeholder} disabled={ro} invalid={!!e?.[i]?.[name]} autoComplete="off" {...register(`cars.${i}.${name}`)} />
    </Field>
  );
  return (
    <Modal
      title="Autos de apoyo del Grupo"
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
            <Button loading={formState.isSubmitting} onClick={save} id="btn-support-vehicle-save">
              Guardar
            </Button>
          </>
        )
      }
    >
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : (
        <form className="stack" onSubmit={save} noValidate>
          <p className="muted" style={{ margin: 0 }}>
            Los marcados «Sale propuesto» van solos en cada Permiso de Acampe nuevo: el primero en la planilla y los demás en una hoja anexa (la planilla tiene lugar
            para uno solo). En cada campamento se pueden sacar o sumar otros.
            {ro ? ' Los carga Jefatura de Grupo.' : ''}
          </p>
          {cars.fields.map((c, i) => (
            <fieldset key={c.id} className="car-box" id={`support-car-${i}`}>
              <legend>
                Auto {i + 1}
                {!ro ? (
                  <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Quitar el auto ${i + 1}`} title="Quitar" onClick={() => cars.remove(i)}>
                    <Trash2 />
                  </button>
                ) : null}
              </legend>
              <div className="form-grid">
                {f(i, 'vehicle', 'Vehículo de apoyo', 'Ej: vehículo propio')}
                {f(i, 'vehiclePlate', 'Patente')}
                {f(i, 'vehicleBrand', 'Marca')}
                {f(i, 'vehicleModel', 'Modelo')}
                <label className="row full" style={{ gap: 6 }}>
                  <input type="checkbox" disabled={ro} {...register(`cars.${i}.proposed`)} /> Sale propuesto en los permisos nuevos
                </label>
              </div>
            </fieldset>
          ))}
          {!ro && cars.fields.length < 8 ? (
            <div>
              <Button variant="secondary" onClick={() => cars.append({ ...EMPTY })} id="btn-support-car-add">
                <Plus /> Agregar otro auto
              </Button>
            </div>
          ) : null}
          {q.data?.updatedAt ? (
            <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
              Última actualización: {formatDate(q.data.updatedAt.slice(0, 10))}
              {q.data.updatedBy ? ` · ${q.data.updatedBy}` : ''}
            </p>
          ) : null}
        </form>
      )}
    </Modal>
  );
}
