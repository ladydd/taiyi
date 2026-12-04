import { MIGRATE_NAIVE, MIGRATE_SAFE } from '@taiyi/app-migrate/demo';

/*
 * Starting points for "you are the executor": the common ways a migration goes quietly wrong, and
 * one that does not. Each is plain ESM exporting migrate({ customers, orders }).
 */

const LOSES_MIDDLE_NAMES = MIGRATE_SAFE.replace(
  "const space = s.indexOf(' ');\n  return space < 0 ? [s, ''] : [s.slice(0, space), s.slice(space + 1)];",
  "// first and second word; anything after is dropped\n  const [given, family] = s.split(' ');\n  return [given, family ?? ''];",
);

const FLOAT_MONEY = MIGRATE_SAFE.replace(
  "function yuan(cents) {\n  const a = Math.abs(cents);\n  return (cents < 0 ? '-' : '') + Math.floor(a / 100) + '.' + String(a % 100).padStart(2, '0');\n}",
  "// divide and print: what could go wrong?\nfunction yuan(cents) {\n  return String(cents / 100);\n}",
);

export const PRESETS: { id: string; label: string; hint: string; code: string }[] = [
  { id: 'naive', label: 'skip rows with no name', hint: 'what attempt 1 did: tidy, and wrong', code: MIGRATE_NAIVE },
  { id: 'middle', label: 'first word / second word', hint: 'keeps every row, loses name parts', code: LOSES_MIDDLE_NAMES },
  { id: 'float', label: 'cents / 100', hint: 'keeps every row and name, prints money as a float', code: FLOAT_MONEY },
  { id: 'safe', label: 'the careful one', hint: 'every row, every character, integer money', code: MIGRATE_SAFE },
];
