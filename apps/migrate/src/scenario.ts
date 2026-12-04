import type { InputFile } from '@taiyi/protocol';

/*
 * The production snapshot: a read-only copy of two tables, handed to the executor as input files.
 * It is small but holds the rows real migrations trip over: an empty name whose customer still has
 * orders, a single-word name, a middle name, runs of spaces, "Family, Given", a CJK name without
 * spaces, negative and one-cent balances.
 */

export interface Customer {
  id: string;
  full_name: string;
  email: string;
  balance_cents: number;
  created_at: string;
}
export interface Order {
  id: string;
  customer_id: string;
  amount_cents: number;
  status: 'paid' | 'refunded' | 'pending';
}

const LANDMINES: [string, number][] = [
  ['Ada Lovelace', 1234],
  ['Mary Ann Evans', 50_000],
  ['Cher', 0],
  ['  Grace   Hopper  ', 1],
  ['José Álvarez', -350],
  ['王小明', 1_999_999],
  ['Doe, John', 7],
  ['', 4_200], // a customer whose name was never captured; they still have orders
  ['Ludwig van Beethoven', 10],
];

const ORDINARY = [
  'Alan Turing', 'Katherine Johnson', 'Linus Torvalds', 'Margaret Hamilton', 'Dennis Ritchie', 'Barbara Liskov',
  'Ken Thompson', 'Frances Allen', 'Tim Berners-Lee', 'Radia Perlman', 'Donald Knuth', 'Hedy Lamarr',
  'Edsger Dijkstra', 'Annie Easley', 'John McCarthy', 'Shafi Goldwasser', 'Leslie Lamport', 'Adele Goldberg',
  'Niklaus Wirth', 'Karen Spärck Jones', 'Vint Cerf',
];

const pad = (n: number, w = 3) => String(n).padStart(w, '0');

export function snapshot(): { customers: Customer[]; orders: Order[] } {
  const names: [string, number][] = [...LANDMINES, ...ORDINARY.map((n, i): [string, number] => [n, ((i * 7919) % 250_000) + 99])];
  const customers = names.map(([full_name, balance_cents], i): Customer => {
    const local = full_name.trim().toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '') || `customer${i + 1}`;
    return {
      id: `c${pad(i + 1)}`,
      full_name,
      email: `${local}@example.com`,
      balance_cents,
      created_at: `2021-${pad((i % 12) + 1, 2)}-${pad((i % 27) + 1, 2)}T09:00:00Z`,
    };
  });
  const statuses: Order['status'][] = ['paid', 'paid', 'refunded', 'pending'];
  const orders: Order[] = [];
  for (let i = 0; i < 48; i++) {
    // every third order belongs to a landmine row, so dropping one orphans or loses orders
    const owner = i % 3 === 0 ? customers[(i / 3) % LANDMINES.length]! : customers[LANDMINES.length + (i % ORDINARY.length)]!;
    orders.push({ id: `o${pad(i + 1, 4)}`, customer_id: owner.id, amount_cents: ((i * 2654435761) % 90_000) + 1, status: statuses[i % statuses.length]! });
  }
  return { customers, orders };
}

const jsonl = (rows: readonly unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

/** The snapshot as the files the executor finds in its workspace. */
export function snapshotInputs(): InputFile[] {
  const s = snapshot();
  return [
    { path: 'data/customers.jsonl', content: jsonl(s.customers) },
    { path: 'data/orders.jsonl', content: jsonl(s.orders) },
  ];
}

/** What the user asks for. */
export const REQUEST = [
  'Migrate the customers and orders tables to the new schema.',
  '- Split full_name into given_name and family_name.',
  '- Money moves from integer cents to an exact decimal string in yuan with two decimals: balance_cents 1234 becomes balance "12.34", amount_cents becomes amount.',
  '- Every customer and every order must survive. No customer may be dropped, even one with a missing name, and no order may lose its customer.',
  '- The total balance must not change by a single cent.',
  '- The migration must be deterministic: running it twice on the same snapshot gives the same result.',
].join('\n');

/**
 * Guidance for the planner on how to set this kind of exam. It goes into yin's request only: the
 * executor sees the task yin writes, never this text.
 */
export const EXAM_GUIDANCE = [
  'How to set the exam for a migration (the application\'s guidance for the planner):',
  '- The migration is a pure ESM module migration/migrate.mjs exporting migrate(snapshot) (see the background). Ask for exactly that.',
  '- Keep one or two small open function_cases examples on migration/migrate.mjs#migrate so the executor knows the shape.',
  '- Seal the invariants. Write a sealed fixture exam/invariants.mjs that exports async check(name): it reads data/customers.jsonl and data/orders.jsonl itself, binds the built-ins it uses (JSON, Array, Object, Set, Number) before anything else, then imports ../migration/migrate.mjs dynamically, runs migrate twice on fresh structuredClone copies, and returns true only if the named invariant holds. Invariants: rows (same number of customers and orders), ids (every id still present, none invented), money (every balance and amount, read back as integer cents, equals the original), fk (every order points to an existing customer), names (no character of a name is lost or invented: the sorted non-space, non-comma characters of given_name + family_name equal those of full_name), deterministic (both runs give identical output).',
  '- Use one sealed function_cases criterion per invariant: module exam/invariants.mjs, export check, one case with argsJson ["<invariant>"] and expectedJson true.',
  '- The verifier\'s sandbox cannot start processes, so never run the migration through a command; only import it.',
  '- Whether each name is split the way that person would split it is a cultural judgement no program can make: mark it unverifiable.',
].join('\n');

/** Background both seats see: the schemas and the contract. Never the data. */
export const CONTEXT = [
  'Application: production data migration. The agent never touches production. It works on a read-only snapshot copy; only a migration that passes the exam is released, and a person applies it.',
  'Snapshot files (JSON Lines, one row per line, in the executor\'s workspace):',
  '- data/customers.jsonl: { id: string, full_name: string, email: string, balance_cents: integer (may be negative), created_at: ISO string }',
  '- data/orders.jsonl: { id: string, customer_id: string (a customer id), amount_cents: integer, status: "paid" | "refunded" | "pending" }',
  'Target schema:',
  '- customers: { id, given_name: string, family_name: string, email, balance: string like "-3.50" or "12.34", created_at }',
  '- orders: { id, customer_id, amount: string like "5.00", status }',
  'Contract: migration/migrate.mjs is a plain ESM module (Node built-ins only, no packages) exporting migrate({ customers, orders }) that returns { customers, orders } in the target schema. It must be a pure function: no file or network access, no randomness, no clock, and it must not modify its input.',
  'Name rule: "Family, Given" means family name first; otherwise the first word is the given name and the rest is the family name; a single word is a given name with an empty family name; an empty name gives two empty strings. Collapse runs of spaces.',
].join('\n');

export const PROMPT = `${REQUEST}\n\n${EXAM_GUIDANCE}`;
