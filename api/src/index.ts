import { config } from './config';
import { sequelize } from './db';
import { installAuditHooks } from './lib/audit';
import { createApp } from './app';
import { startInvoiceRetries } from './lib/arca';

async function main() {
  await sequelize.authenticate();
  installAuditHooks();
  const app = createApp();
  // Facturas de ARCA que quedaron sin respuesta
  startInvoiceRetries();
  app.listen(config.port, () => {
    console.log(`✓ API de ALCONBAR Gestión en http://localhost:${config.port}/api/v1`);
  });
}

main().catch((err) => {
  console.error('No se pudo iniciar la API:', err.message ?? err);
  process.exit(1);
});
