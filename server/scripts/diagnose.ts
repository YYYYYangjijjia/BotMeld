import { DatabaseSync } from 'node:sqlite';
import { diagnostics } from '../src/observations.ts';
const path = process.argv[2];
if (!path) throw Error('diagnose.ts <BotMeld database>');
const db = new DatabaseSync(path, { readOnly: true });
try {
  console.log(JSON.stringify(diagnostics(db), null, 2));
} finally {
  db.close();
}
