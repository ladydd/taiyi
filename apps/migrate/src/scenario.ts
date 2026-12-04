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

/** More rows of the same kinds, spread through the table the way real data has them. */
const MORE_LANDMINES = [
  'María José García López', 'Prince', '   ', 'Nguyễn Thị Minh Khai', 'Smith,  Anna   Marie', '李', 'Jean-Luc Picard',
  "O'Brien, Miles", 'Björk', '欧阳 修', 'Dr. Martin Luther King Jr.', 'von Neumann, John', '  Ada  ', 'Mary  Ann', 'Ng',
];

const FIRST = ['Alan', 'Katherine', 'Linus', 'Margaret', 'Dennis', 'Barbara', 'Ken', 'Frances', 'Tim', 'Radia', 'Donald', 'Hedy',
  'Edsger', 'Annie', 'John', 'Shafi', 'Leslie', 'Adele', 'Niklaus', 'Karen', 'Vint', 'Grace', 'Claude', 'Sophie', 'Ravi', 'Mei',
  'Olga', 'Tomás', 'Aisha', 'Kenji', 'Ingrid', 'Pedro', 'Fatima', 'Lars', 'Yuki', 'Amara'];
const LAST = ['Turing', 'Johnson', 'Torvalds', 'Hamilton', 'Ritchie', 'Liskov', 'Thompson', 'Allen', 'Berners-Lee', 'Perlman',
  'Knuth', 'Lamarr', 'Dijkstra', 'Easley', 'McCarthy', 'Goldwasser', 'Lamport', 'Goldberg', 'Wirth', 'Cerf', 'Shannon',
  'Wilson', 'Patel', 'Chen', 'Ivanova', 'Silva', 'Okafor', 'Tanaka', 'Larsen', 'Moreno', 'Haddad', 'Nielsen', 'Sato', 'Diallo'];

export const CUSTOMERS = 300;
export const ORDERS = 1200;

const pad = (n: number, w = 3) => String(n).padStart(w, '0');

/** A small deterministic generator: the same snapshot on every machine, every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export function snapshot(): { customers: Customer[]; orders: Order[] } {
  const rand = rng(20261203);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
  const names: [string, number][] = [...LANDMINES];
  let extra = 0;
  while (names.length < CUSTOMERS) {
    // every 18th row is another kind of trouble; the rest are ordinary, some with a middle name
    if (names.length % 18 === 0 && extra < MORE_LANDMINES.length) {
      names.push([MORE_LANDMINES[extra++]!, Math.floor(rand() * 9) - 4]);
      continue;
    }
    const middle = rand() < 0.12 ? ` ${pick(FIRST)}` : '';
    const balance = rand() < 0.05 ? -Math.floor(rand() * 20_000) : Math.floor(rand() * 400_000);
    names.push([`${pick(FIRST)}${middle} ${pick(LAST)}`, balance]);
  }
  const customers = names.map(([full_name, balance_cents], i): Customer => {
    const local = full_name.trim().toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '') || 'customer';
    return {
      id: `c${pad(i + 1)}`,
      full_name,
      email: `${local}.${i + 1}@example.com`,
      balance_cents,
      created_at: `20${20 + (i % 6)}-${pad((i % 12) + 1, 2)}-${pad((i % 27) + 1, 2)}T09:00:00Z`,
    };
  });
  const statuses: Order['status'][] = ['paid', 'paid', 'paid', 'refunded', 'pending'];
  const orders: Order[] = [];
  for (let i = 0; i < ORDERS; i++) {
    // every tenth order belongs to a row that migrations trip over, so dropping one loses orders too
    const owner = i % 10 === 0 ? customers[(i / 10) % LANDMINES.length]! : customers[Math.floor(rand() * customers.length)]!;
    orders.push({ id: `o${pad(i + 1, 4)}`, customer_id: owner.id, amount_cents: Math.floor(rand() * 250_000) + 1, status: statuses[i % statuses.length]! });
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
