import { config } from './config.js';
import { openDatabase, setupDatabase } from './database.js';

const db = openDatabase(config.database);
try {
  await setupDatabase(db, config.database.database);
  console.log('Setup MySQL selesai.');
} finally {
  await db.close();
}
