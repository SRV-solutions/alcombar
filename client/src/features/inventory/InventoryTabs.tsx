import { useNavigate } from 'react-router-dom';
import { Tabs } from '../../components/ui';

/** Pestañas Bienes / Préstamos / Camión del inventario. */
export function InventoryTabs({ value }: { value: 'bienes' | 'prestamos' | 'camion' }) {
  const navigate = useNavigate();
  return (
    <Tabs
      tabs={[
        { key: 'bienes', label: 'Bienes' },
        { key: 'prestamos', label: 'Préstamos' },
        { key: 'camion', label: 'Camión' },
      ]}
      value={value}
      onChange={(k) => navigate(k === 'bienes' ? '/inventario' : k === 'camion' ? '/inventario/camion' : '/inventario/prestamos')}
    />
  );
}
