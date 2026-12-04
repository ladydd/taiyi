import type { Customer, Order } from './scenario';

/*
 * The six invariants of the migration's sealed exam, as a pure module. The console's "you are the
 * executor" mode uses it to check a migration in the browser; a test keeps it in agreement with the
 * sealed checker the verifier runs. It never runs the migration itself: it only compares the snapshot
 * with what the migration returned.
 */

export type InvariantId = 'rows' | 'ids' | 'money' | 'fk' | 'names' | 'deterministic';

export const INVARIANTS_LIST: { id: InvariantId; label: string }[] = [
  { id: 'rows', label: 'every customer and every order survives' },
  { id: 'ids', label: 'every id is still there, none invented' },
  { id: 'money', label: 'every balance and amount equals the original, to the cent' },
  { id: 'fk', label: 'every order still points to an existing customer' },
  { id: 'names', label: 'no character of a name is lost or invented' },
  { id: 'deterministic', label: 'two runs on the same snapshot give the same result' },
];

export interface InvariantResult {
  id: InvariantId;
  label: string;
  ok: boolean;
  /** ids of the rows that break it */
  offenders: string[];
  detail: string;
}

type Row = Record<string, unknown>;
export interface Migrated {
  customers: Row[];
  orders: Row[];
}

/** "-3.50" -> -350; anything that is not an exact two-decimal string is NaN. */
export function cents(s: unknown): number {
  if (typeof s !== 'string' || !/^-?\d+\.\d{2}$/.test(s)) return NaN;
  const neg = s.startsWith('-');
  const [i, f] = s.replace('-', '').split('.') as [string, string];
  const v = Number(i) * 100 + Number(f);
  return neg ? -v : v;
}

export const nameChars = (s: unknown) => [...String(s ?? '').replace(/[\s,]+/g, '')].sort().join('');

export function shapeOk(x: unknown): x is Migrated {
  return !!x && typeof x === 'object' && Array.isArray((x as Migrated).customers) && Array.isArray((x as Migrated).orders);
}

export function checkInvariants(before: { customers: Customer[]; orders: Order[] }, a: unknown, b: unknown): InvariantResult[] {
  const label = (id: InvariantId) => INVARIANTS_LIST.find((x) => x.id === id)!.label;
  if (!shapeOk(a)) {
    return INVARIANTS_LIST.map(({ id }) => ({ id, label: label(id), ok: false, offenders: [], detail: 'migrate did not return { customers, orders }' }));
  }
  const byId = new Map(a.customers.map((c) => [String(c.id), c]));
  const ordersById = new Map(a.orders.map((o) => [String(o.id), o]));
  const lostC = before.customers.filter((c) => !byId.has(c.id)).map((c) => c.id);
  const lostO = before.orders.filter((o) => !ordersById.has(o.id)).map((o) => o.id);
  const known = new Set([...before.customers.map((c) => c.id), ...before.orders.map((o) => o.id)]);
  const invented = [...a.customers, ...a.orders].map((r) => String(r.id)).filter((id) => !known.has(id));

  const money = [
    ...before.customers.filter((c) => !byId.has(c.id) || cents(byId.get(c.id)!.balance) !== c.balance_cents).map((c) => c.id),
    ...before.orders.filter((o) => !ordersById.has(o.id) || cents(ordersById.get(o.id)!.amount) !== o.amount_cents).map((o) => o.id),
  ];
  const orphans = a.orders.filter((o) => !byId.has(String(o.customer_id))).map((o) => String(o.id));
  const names = before.customers
    .filter((c) => {
      const m = byId.get(c.id);
      return !m || typeof m.given_name !== 'string' || typeof m.family_name !== 'string' || nameChars(`${m.given_name}${m.family_name}`) !== nameChars(c.full_name);
    })
    .map((c) => c.id);
  const same = shapeOk(b) && JSON.stringify(a) === JSON.stringify(b);

  const n = (xs: unknown[], what: string) => `${xs.length} ${what}`;
  return [
    {
      id: 'rows',
      label: label('rows'),
      ok: a.customers.length === before.customers.length && a.orders.length === before.orders.length,
      offenders: [...lostC, ...lostO],
      detail: `${a.customers.length}/${before.customers.length} customers, ${a.orders.length}/${before.orders.length} orders`,
    },
    {
      id: 'ids',
      label: label('ids'),
      ok: lostC.length + lostO.length + invented.length === 0,
      offenders: [...lostC, ...lostO, ...invented],
      detail: `${n(lostC, 'customers')} and ${n(lostO, 'orders')} missing, ${invented.length} invented`,
    },
    { id: 'money', label: label('money'), ok: money.length === 0, offenders: money, detail: `${n(money, 'rows')} off by at least a cent, or missing` },
    { id: 'fk', label: label('fk'), ok: orphans.length === 0, offenders: orphans, detail: `${n(orphans, 'orders')} point to no customer` },
    { id: 'names', label: label('names'), ok: names.length === 0, offenders: names, detail: `${n(names, 'names')} lost or invented a character` },
    { id: 'deterministic', label: label('deterministic'), ok: same, offenders: [], detail: same ? 'both runs identical' : 'the two runs differ' },
  ];
}
