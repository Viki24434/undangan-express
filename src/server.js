import { createServer } from 'node:http';
import { config } from './config.js';
import { openDatabase, setupDatabase } from './database.js';
import { createApp } from './app.js';

if (config.production && (!config.publicSiteUrl || !process.env.DATA_PATH)) {
  throw new Error(
    'Isi PUBLIC_SITE_URL dan DATA_PATH di environment Hostinger.',
  );
}
if (!/^\/[a-zA-Z0-9/_-]*$/.test(config.cookiePath))
  throw new Error('COOKIE_PATH tidak valid.');

const db = openDatabase(config.database);
if (config.initializeDatabase)
  await setupDatabase(db, config.database.database);
const server = createServer(createApp(db, config));
server.listen(config.port, '0.0.0.0', () =>
  console.log(`Undangan aktif di port ${config.port}`),
);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () =>
    server.close(() => db.close().catch(console.error)),
  );
}
