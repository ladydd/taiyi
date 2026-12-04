/** Applies a released migration to exported table files. Released next to the migration; a person runs it. */
export const APPLY = `// Apply a released migration. Run by a person, against an export of the tables, never by the agent.
//   node apply.mjs <input dir with customers.jsonl and orders.jsonl> <output dir>
// The input is only read; the result is written to the output dir.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from './migrate.mjs';

const [from, to] = process.argv.slice(2);
if (!from || !to) { console.error('usage: node apply.mjs <input dir> <output dir>'); process.exit(2); }
const load = (f) => readFileSync(join(from, f), 'utf8').split('\\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const out = migrate({ customers: load('customers.jsonl'), orders: load('orders.jsonl') });
mkdirSync(to, { recursive: true });
for (const t of ['customers', 'orders']) writeFileSync(join(to, t + '.jsonl'), out[t].map((r) => JSON.stringify(r)).join('\\n') + '\\n');
console.log('migrated', out.customers.length, 'customers and', out.orders.length, 'orders into', to);
`;
