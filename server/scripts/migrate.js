import { createDb } from '../src/db/index.js';

const db = createDb();
await db.migrate();
console.log(`[convert] schema applied (${db.dialect})`);
await db.close();
