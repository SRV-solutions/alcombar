import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { campSupportVehicleSchema, formatDate, type CampSupportVehicle } from '@shared';
import { api } from '../../lib/api';
import { applyServerErrors } from '../../lib/forms';
import { useToast } from '../../lib/toast';
import { Button, ErrorBox, Field, Input, Loading, Modal } from '../../components/ui';

export type SupportVehicle = CampSupportVehicle & { updatedAt: string | null; updatedBy: string | null; canEdit: boolean };
type Form = { vehicle: string; vehiclePlate: string; vehicleBrand: string; vehicleModel: string };

export const useSupportVehicle = (enabled = true) =>
  useQuery({ queryKey: ['camp-support-vehicle'], queryFn: () => api.get<SupportVehicle>('/camps/support-vehicle'), staleTime: 60_000, enabled });

/** «Vehículo propio · Marca Modelo · AA 000 AA» en una línea, o null si no está cargado. */
export function vehicleLine(v: Partial<Record<keyof Form, string | null | undefined>>) {
  const parts = [v.vehicle, [v.vehicleBrand, v.vehicleModel].filter(Boolean).join(' '), v.vehiclePlate].map((x) => (x ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * El auto de apoyo del Grupo, con los mismos datos que pide el Permiso de Acampe. Lo carga Jefatura una vez y
 * sale propuesto en cada permiso nuevo; en cada campamento se puede cambiar.
 */
export function SupportVehicleDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useSupportVehicle();
  const { register, handleSubmit, reset, setError, formState } = useForm<Form>({ resolver: zodResolver(campSupportVehicleSchema) as never });
  useEffect(() => {
    if (q.data) reset({ vehicle: q.data.vehicle ?? '', vehiclePlate: q.data.vehiclePlate ?? '', vehicleBrand: q.data.vehicleBrand ?? '', vehicleModel: q.data.vehicleModel ?? '' });
  }, [q.data, reset]);
  const ro = !q.data?.canEdit;
  const e = formState.errors;
  const save = handleSubmit(async (v) => {
    try {
      qc.setQueryData(['camp-support-vehicle'], await api.put<SupportVehicle>('/camps/support-vehicle', v));
      toast.ok('Auto de apoyo guardado');
      onClose();
    } catch (err) {
      if (!applyServerErrors(err, setError)) toast.error(err);
    }
  });
  const f = (name: keyof Form, label: string, placeholder?: string) => (
    <Field label={label} error={e[name]?.message}>
      <Input placeholder={placeholder} disabled={ro} invalid={!!e[name]} autoComplete="off" {...register(name)} />
    </Field>
  );
  return (
    <Modal
      title="Auto de apoyo del Grupo"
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
        <form className="form-grid" onSubmit={save} noValidate>
          <p className="full muted" style={{ margin: 0 }}>
            Sale propuesto en cada Permiso de Acampe nuevo, en «Vehículo de apoyo». Si un campamento usa otro, se cambia en el permiso de ese campamento.
            {ro ? ' Lo carga Jefatura de Grupo.' : ''}
          </p>
          {f('vehicle', 'Vehículo de apoyo', 'Ej: vehículo propio')}
          {f('vehiclePlate', 'Patente')}
          {f('vehicleBrand', 'Marca')}
          {f('vehicleModel', 'Modelo')}
          {q.data?.updatedAt ? (
            <p className="full muted" style={{ margin: 0, fontSize: '0.85rem' }}>
              Última actualización: {formatDate(q.data.updatedAt.slice(0, 10))}
              {q.data.updatedBy ? ` · ${q.data.updatedBy}` : ''}
            </p>
          ) : null}
        </form>
      )}
    </Modal>
  );
}
