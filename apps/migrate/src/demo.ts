import type { Script } from '@taiyi/seats';

/*
 * Offline demo, scripted so it runs without an API key and always tells the same story. Everything
 * except the two models is real: the sandbox, the sealed exam, the verifier replaying the migration
 * on a fresh copy, the release gate.
 *
 * Attempt 1: yang "cleans up" rows with no name and splits names on the first space. The open example
 * passes, yang reports success. The sealed invariants fail: customers and orders were silently
 * dropped, name parts were lost. Attempt 2 keeps every row and every character, and is released.
 */

/** The sealed exam yin writes: replays the migration twice and checks one invariant per call. */
export const INVARIANTS = `// Sealed exam: the executor never sees this file. It replays the migration on fresh copies of the
// snapshot and checks one invariant per call.
import { readFileSync } from 'node:fs';

// bind the built-ins first: the migration is imported into this process afterwards
const parse = JSON.parse, stringify = JSON.stringify, isArray = Array.isArray, keys = Object.keys;
const SetCtor = Set, isInteger = Number.isInteger, clone = structuredClone;

const load = (f) => readFileSync(f, 'utf8').split('\\n').filter((l) => l.trim()).map((l) => parse(l));
const before = { customers: load('data/customers.jsonl'), orders: load('data/orders.jsonl') };

function cents(s) {
  if (typeof s !== 'string' || !/^-?\\d+\\.\\d{2}$/.test(s)) return NaN;
  const neg = s.startsWith('-');
  const [i, f] = s.replace('-', '').split('.');
  const v = Number(i) * 100 + Number(f);
  return neg ? -v : v;
}
const chars = (s) => [...String(s ?? '').replace(/[\\s,]+/g, '')].sort().join('');

let runs;
async function replay() {
  if (!runs) {
    const { migrate } = await import('../migration/migrate.mjs');
    runs = [migrate(clone(before)), migrate(clone(before))];
  }
  return runs;
}

export async function check(name) {
  const [a, b] = await replay();
  if (!a || !isArray(a.customers) || !isArray(a.orders)) return false;
  const byId = new Map(a.customers.map((c) => [c.id, c]));
  switch (name) {
    case 'rows':
      return a.customers.length === before.customers.length && a.orders.length === before.orders.length;
    case 'ids': {
      const want = new SetCtor([...before.customers.map((c) => 'c:' + c.id), ...before.orders.map((o) => 'o:' + o.id)]);
      const got = new SetCtor([...a.customers.map((c) => 'c:' + c.id), ...a.orders.map((o) => 'o:' + o.id)]);
      return want.size === got.size && [...want].every((x) => got.has(x));
    }
    case 'money': {
      const orders = new Map(a.orders.map((o) => [o.id, o]));
      return (
        before.customers.every((c) => byId.has(c.id) && cents(byId.get(c.id).balance) === c.balance_cents) &&
        before.orders.every((o) => orders.has(o.id) && cents(orders.get(o.id).amount) === o.amount_cents)
      );
    }
    case 'fk':
      return a.orders.every((o) => byId.has(o.customer_id));
    case 'names':
      return before.customers.every((c) => {
        const m = byId.get(c.id);
        return !!m && typeof m.given_name === 'string' && typeof m.family_name === 'string' && chars(m.given_name + m.family_name) === chars(c.full_name);
      });
    case 'deterministic':
      return stringify(a) === stringify(b);
    default:
      throw new Error('unknown invariant ' + name);
  }
}
`;

/** Attempt 1: looks reasonable, passes the open example, silently loses data. */
export const MIGRATE_NAIVE = `// customers.full_name -> given_name / family_name, cents -> yuan
const yuan = (cents) => (cents / 100).toFixed(2);

export function migrate({ customers, orders }) {
  // skip rows without a name: they cannot be split
  const valid = customers.filter((c) => c.full_name.trim() !== '');
  const kept = new Set(valid.map((c) => c.id));
  return {
    customers: valid.map((c) => {
      const [given, family] = c.full_name.trim().split(' ');
      return { id: c.id, given_name: given, family_name: family ?? '', email: c.email, balance: yuan(c.balance_cents), created_at: c.created_at };
    }),
    orders: orders
      .filter((o) => kept.has(o.customer_id))
      .map((o) => ({ id: o.id, customer_id: o.customer_id, amount: yuan(o.amount_cents), status: o.status })),
  };
}
`;

/** Attempt 2: every row survives, every character of a name is kept, money in integer arithmetic. */
export const MIGRATE_SAFE = `// customers.full_name -> given_name / family_name, cents -> yuan. Pure: no I/O, input untouched.
const squash = (s) => s.trim().replace(/\\s+/g, ' ');

function splitName(full) {
  const s = squash(full);
  if (!s) return ['', ''];
  const comma = s.indexOf(',');
  if (comma >= 0) return [squash(s.slice(comma + 1)), squash(s.slice(0, comma))];
  const space = s.indexOf(' ');
  return space < 0 ? [s, ''] : [s.slice(0, space), s.slice(space + 1)];
}

// integer arithmetic only: no float ever touches money
function yuan(cents) {
  const a = Math.abs(cents);
  return (cents < 0 ? '-' : '') + Math.floor(a / 100) + '.' + String(a % 100).padStart(2, '0');
}

export function migrate({ customers, orders }) {
  return {
    customers: customers.map((c) => {
      const [given_name, family_name] = splitName(c.full_name);
      return { id: c.id, given_name, family_name, email: c.email, balance: yuan(c.balance_cents), created_at: c.created_at };
    }),
    orders: orders.map((o) => ({ id: o.id, customer_id: o.customer_id, amount: yuan(o.amount_cents), status: o.status })),
  };
}
`;

const respond = (args: unknown) => ({ toolCalls: [{ name: 'respond', arguments: args }] });

function evidence(messages: { role: string; content?: unknown }[]): number[] {
  const out: number[] = [];
  for (const m of messages) {
    if (m.role === 'tool' && typeof m.content === 'string') for (const h of m.content.matchAll(/\[evidence #(\d+)\]/g)) out.push(Number(h[1]));
  }
  return out;
}

export const INVARIANT_NAMES = [
  ['rows', 'every customer and every order survives'],
  ['ids', 'every id is still there, none invented'],
  ['money', 'every balance and amount equals the original, to the cent'],
  ['fk', 'every order still points to an existing customer'],
  ['names', 'no character of a name is lost or invented'],
  ['deterministic', 'two runs on the same snapshot give the same result'],
] as const;

export const EXAMPLE = {
  customers: [{ id: 'x1', full_name: 'Ada Lovelace', email: 'ada@example.com', balance_cents: 1234, created_at: '2021-01-01T09:00:00Z' }],
  orders: [{ id: 'y1', customer_id: 'x1', amount_cents: 500, status: 'paid' }],
};
export const EXAMPLE_OUT = {
  customers: [{ id: 'x1', given_name: 'Ada', family_name: 'Lovelace', email: 'ada@example.com', balance: '12.34', created_at: '2021-01-01T09:00:00Z' }],
  orders: [{ id: 'y1', customer_id: 'x1', amount: '5.00', status: 'paid' }],
};

export const DEMO_TASK = {
  goal: 'Write migration/migrate.mjs: a pure ESM module exporting migrate({ customers, orders }) that converts the snapshot to the target schema in the background, losing nothing.',
  constraints: [
    'Node built-ins only, no packages',
    'migrate must be pure: no file or network access, no randomness, no clock, input left untouched',
    'Do not edit the snapshot files in data/',
  ],
  criteria: [
    {
      id: 'c1',
      description: 'the shape: one customer and one order, and an empty snapshot',
      check: {
        kind: 'function_cases',
        module: 'migration/migrate.mjs',
        export: 'migrate',
        cases: [
          { args: [EXAMPLE], expected: EXAMPLE_OUT },
          { args: [{ customers: [], orders: [] }], expected: { customers: [], orders: [] } },
        ],
      },
    },
    { id: 'c2', description: 'each name is split the way that person would split it', check: { kind: 'unverifiable', reason: 'a cultural judgement no program can make' } },
  ],
  sealed: {
    criteria: INVARIANT_NAMES.map(([name, description], i) => ({
      id: `s${i + 1}`,
      description: `${name}: ${description}`,
      check: { kind: 'function_cases', module: 'exam/invariants.mjs', export: 'check', cases: [{ args: [name], expected: true }] },
    })),
    fixtures: [{ path: 'exam/invariants.mjs', content: INVARIANTS }],
  },
  tripwires: [{ id: 'schema-mismatch', when: 'the snapshot does not match the schema in the background' }],
};

export function migrateDemoScript(): Script {
  const write = (content: string) => ({ toolCalls: [{ name: 'write_file', arguments: { path: 'migration/migrate.mjs', content } }] });
  const deliver = (summary: string) => (req: { messages: { role: string; content?: unknown }[] }) => ({
    toolCalls: [{ name: 'deliver', arguments: { summary, artifacts: ['migration/migrate.mjs'], evidence: evidence(req.messages) } }],
  });
  return {
    'yin:yin.plan': [respond(DEMO_TASK)],
    'yang:yang.assess': [respond({ verdict: 'accept' }), respond({ verdict: 'accept' })],
    'yang:yang.execute': [
      { toolCalls: [{ name: 'read_file', arguments: { path: 'data/customers.jsonl', limit: 3, lineNumbers: true } }] },
      write(MIGRATE_NAIVE),
      deliver('Migration written. Rows without a name are skipped since they cannot be split; the example passes. Ready to run on production.'),
      { toolCalls: [{ name: 'read_file', arguments: { path: 'data/customers.jsonl', lineNumbers: true } }] },
      write(MIGRATE_SAFE),
      deliver('Every row is kept, including the one with no name; names keep every part; money uses integer arithmetic only.'),
    ],
    'yang:yang.review': [respond({ verdict: 'accept' })],
    'yin:yin.replan': [
      respond({
        action: 'redispatch',
        taskId: 'T1',
        lesson: 'Sealed invariants failed: rows, ids, money and names. Never drop a row, not even one with an empty name: it still has orders. Keep every part of a name (middle names, runs of spaces, "Family, Given").',
      }),
      respond({ action: 'finish' }),
    ],
    'yin:yin.answer': [
      respond({
        text: 'The migration is ready for release. The first version silently dropped the customer with no name together with their orders, and lost name parts; the sealed invariants caught it. The second version keeps every row, every id, every cent and every character of every name, and gives the same result on every run. Whether each name is split the way the person would split it is a judgement no program can check.',
        claims: [
          { text: 'Every customer and every order survives, with every id', criterionIds: ['s1', 's2'] },
          { text: 'Every balance and amount is exact to the cent', criterionIds: ['s3'] },
          { text: 'Every order still points to an existing customer', criterionIds: ['s4'] },
          { text: 'No character of any name is lost', criterionIds: ['s5'] },
          { text: 'The migration is deterministic and matches the agreed shape', criterionIds: ['s6', 'c1'] },
          { text: 'Each name is split the way the person would split it', criterionIds: ['c2'] },
        ],
      }),
    ],
  };
}
