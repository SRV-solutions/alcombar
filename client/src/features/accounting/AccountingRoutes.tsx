import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { Empty, PageHeader } from '../../components/ui';
import { AccountingHome } from './AccountingHome';
import { FeesPage } from './FeesPage';
import { UnitBoxPage } from './UnitBoxPage';
import { ReceiptPage } from './ReceiptPage';
import { CobrarPage } from './CobrarPage';
import { CajaPage } from './CajaPage';
import { ArcaPage, InvoicePage } from './Invoices';
import './accounting.css';

function NoAccess() {
  return (
    <>
      <PageHeader title="Sin acceso" />
      <Empty>No tenés permiso para ver esta sección.</Empty>
    </>
  );
}

/** Contabilidad: rutas internas del módulo (se monta en App.tsx en /contabilidad/*). */
export function AccountingRoutes() {
  const { can } = useAuth();
  const accounting = can('accounting', 'view');
  const fees = can('fees', 'view');
  const { canAll } = useAuth();
  // Cobrar y la caja de Secretaría son para todo el Grupo (Secretaría y Tesorería)
  const cobra = canAll('fees', 'create');
  const caja = canAll('accounting', 'view');
  // La factura electrónica la configura Tesorería; las facturas las ve quien ve los cobros
  const arca = canAll('accounting', 'approve');
  const invoices = canAll('fees', 'view') || canAll('accounting', 'view');
  return (
    <Routes>
      <Route index element={accounting ? <AccountingHome /> : <Navigate to="cuotas" replace />} />
      <Route path="cuotas" element={fees ? <FeesPage /> : <NoAccess />} />
      <Route path="caja-unidad" element={accounting ? <UnitBoxPage /> : <NoAccess />} />
      <Route path="recibos/:id" element={fees ? <ReceiptPage /> : <NoAccess />} />
      <Route path="cobrar" element={cobra ? <CobrarPage /> : <NoAccess />} />
      <Route path="cobrar/:kind/:id" element={cobra ? <CobrarPage /> : <NoAccess />} />
      <Route path="caja" element={caja ? <CajaPage /> : <NoAccess />} />
      <Route path="arca" element={arca ? <ArcaPage /> : <NoAccess />} />
      <Route path="facturas/:id" element={invoices ? <InvoicePage /> : <NoAccess />} />
      <Route path="*" element={<Navigate to="/contabilidad" replace />} />
    </Routes>
  );
}
