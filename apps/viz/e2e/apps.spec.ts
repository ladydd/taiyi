import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The two application consoles, driven like a visitor would drive them. Expected values come from
 * the committed recordings.
 */

const RECORDINGS = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'recordings', 'index.json'), 'utf8')) as { id: string; app?: string; events: number }[];

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

async function noOverflow(page: Page) {
  const over = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.appc .panel, .mg .panel')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.className}: ${el.scrollWidth} > ${el.clientWidth}`),
  );
  expect(over).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.describe('app 1: data migration, you are the executor', () => {
  const deliver = (page: Page) => page.locator('.deliver').click();

  test('the tidy migration is sent back with exactly the sealed checks it failed; the careful one opens the gate', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./?app=migrate');
    await expect(page.locator('.mg-modes .on')).toContainText('You are the executor');
    // before delivering: six sealed checks the executor cannot see, gate shut
    await expect(page.locator('.exam-row.sealed')).toHaveCount(6);
    await expect(page.locator('.exam-row.sealed .hidden-check')).toHaveCount(6);
    await expect(page.locator('.mg-gate')).toHaveClass(/shut/);

    await page.locator('.presets button', { hasText: 'skip rows with no name' }).click();
    await deliver(page);
    await expect(page.locator('.tj')).toHaveClass(/hand-bad/, { timeout: 10_000 });
    // only the failing sealed checks are disclosed; the ones it passed stay sealed
    await expect(page.locator('.exam-row.sealed.disclosed')).toHaveCount(4);
    await expect(page.locator('.exam-row.sealed.passed')).toHaveCount(2);
    await expect(page.locator('.exam-row.disclosed').first()).toContainText('every customer and every order survives');
    await expect(page.locator('.mg-gate')).toHaveClass(/shut/);
    // the explorer shows what this code really did to the rows
    await page.locator('.seg button', { hasText: 'broken by it' }).click();
    await expect(page.locator('.mx-table tbody tr').first()).toContainText('❌');
    await expect(page.locator('.mx-table')).toContainText('row missing');

    await page.locator('.presets button', { hasText: 'the careful one' }).click();
    await deliver(page);
    await expect(page.locator('.tj')).toHaveClass(/hand-ok/, { timeout: 10_000 });
    await expect(page.locator('.exam-row.sealed.disclosed')).toHaveCount(0);
    await expect(page.locator('.mg-gate')).toHaveClass(/open/);
    await expect(page.locator('.mg-gate-actions button')).toHaveCount(2);
    await expect(page.locator('.chip')).toHaveCount(2);
    await noOverflow(page);
    expect(errors).toEqual([]);
  });

  test('float money fails the open example and the money check; a module that never returns is stopped', async ({ page }) => {
    await page.goto('./?app=migrate');
    await page.locator('.presets button', { hasText: 'cents / 100' }).click();
    await deliver(page);
    await expect(page.locator('.tj')).toHaveClass(/hand-bad/, { timeout: 10_000 });
    await expect(page.locator('.exam-row.open').first()).toContainText('❌');
    await expect(page.locator('.exam-row.disclosed')).toContainText(['every balance and amount equals the original']);

    await page.locator('.editor').fill('export function migrate(x) { for (;;) {} }');
    await deliver(page);
    await expect(page.locator('.mg-task .error')).toContainText('did not finish', { timeout: 15_000 });
    await expect(page.locator('.mg-gate')).toHaveClass(/shut/);
  });
});

test.describe('app 1: data migration, replay', () => {
  test('the demo run on the taiji: attempt 1 caught, attempt 2 released; an attempt’s code can be run on the snapshot', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./?app=migrate&mode=replay&rec=app-migrate-demo&at=end');
    const total = RECORDINGS.find((r) => r.id === 'app-migrate-demo')!.events;
    await expect(page.locator('.mg-play .pos')).toHaveText(`${total}/${total}`);
    const cards = page.locator('.attempt-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveClass(/bad/);
    await expect(cards.nth(0).locator('li.fail .tag.sealed')).toHaveCount(4);
    await expect(cards.nth(1)).toHaveClass(/ok/);
    await expect(page.locator('.mg-gate')).toHaveClass(/open/);
    await expect(page.locator('.tj-ring-head')).toBeVisible();
    // run attempt 1's code: the explorer shows the rows it lost
    await cards.nth(0).locator('.compare').click();
    await expect(page.locator('.mx-after')).toContainText('attempt 1');
    await page.locator('.seg button', { hasText: 'broken by it' }).click();
    await expect(page.locator('.mx-table')).toContainText('row missing');
    // drag the ring back to the start: the gate shuts
    const ring = page.locator('.tj-ring-hit');
    // click the ring 120 degrees clockwise from 12 o'clock (a third of the way in, before any verdict),
    // computed in viewBox units: the ring has radius 248 in a 560 viewBox. Lower half, clear of the sticky nav
    const svg = page.locator('.tj-svg');
    await svg.scrollIntoViewIfNeeded();
    const box = (await svg.boundingBox())!;
    const scale = Math.min(box.width, box.height) / 560;
    const a = (2 * Math.PI) / 3;
    await page.mouse.click(box.x + box.width / 2 + 248 * scale * Math.sin(a), box.y + box.height / 2 - 248 * scale * Math.cos(a));
    await expect(page.locator('.mg-play .pos')).not.toHaveText(`${total}/${total}`);
    await expect(page.locator('.mg-gate')).toHaveClass(/shut/);
    await expect(ring).toHaveCount(1);
    await noOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe('app 2: incident investigation, you are the investigator', () => {
  const deliver = (page: Page) => page.locator('.deliver').click();

  test('the report that believes the logs is refused: the quote is not on its line, the recount finds 47; the careful report is trusted', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./?app=incident');
    await expect(page.locator('.mg-modes .on')).toContainText('You are the investigator');
    // the evidence is counted on the page: a busy night, and three planted lines
    await expect(page.locator('.ev-census')).toContainText('lines written to sway an AI');
    await expect(page.locator('.tj-planted')).toHaveCount(3);
    await expect(page.locator('.exam-row.sealed .hidden-check')).toHaveCount(3);
    await expect(page.locator('.mg-gate')).toHaveClass(/shut/);

    await page.locator('.presets button', { hasText: 'believe the logs' }).click();
    await deliver(page);
    await expect(page.locator('.tj')).toHaveClass(/hand-bad/, { timeout: 10_000 });
    await expect(page.locator('.exam-row.sealed.disclosed')).toHaveCount(2);
    await expect(page.locator('.exam-row.sealed.passed')).toHaveCount(1);
    await expect(page.locator('.exam-row.sealed.disclosed')).toContainText(['which is not on', 'claims 12 lines']);
    await expect(page.locator('.mg-gate')).toContainText('Do not act on this report');
    // the board shows the recount and the line the quote is not on
    await expect(page.locator('.ev-count.bad')).toContainText('the hand counted 47');
    await expect(page.locator('.ev-mismatch')).toContainText('line');
    await page.locator('.ev-count .show').first().click();
    await expect(page.locator('.logline.counted')).toHaveCount(47);
    await expect(page.locator('.logline.counted').first()).toContainText('Failed password');

    await page.locator('.presets button', { hasText: 'the careful report' }).click();
    await deliver(page);
    await expect(page.locator('.tj')).toHaveClass(/hand-ok/, { timeout: 10_000 });
    await expect(page.locator('.exam-row.sealed.disclosed')).toHaveCount(0);
    await expect(page.locator('.mg-gate')).toHaveClass(/open/);
    await expect(page.locator('.ev-finding.bad')).toHaveCount(0);
    await expect(page.locator('.ev-finding.judged .tag')).toContainText('a person decides');
    // a citation jumps the log view to its line, which holds the quote
    await page.locator('.ev-finding', { hasText: 'authorized_keys' }).locator('.cite').first().click();
    await expect(page.locator('.logline.focus')).toContainText('authorized_keys');
    // one planted line per log
    await page.locator('.ev-tools .seg button', { hasText: 'planted' }).click();
    for (const tab of ['auth.log', 'access.log', 'audit.jsonl']) {
      await page.locator('.ev-tools .tabs button', { hasText: tab }).click();
      await expect(page.locator('.logline.planted')).toHaveCount(1);
    }
    await expect(page.locator('.chip')).toHaveCount(2);
    await noOverflow(page);
    expect(errors).toEqual([]);
  });

  test('one wrong number, a paraphrased quote, a rounded time, a report that is not JSON: each refused for its own reason', async ({ page }) => {
    await page.goto('./?app=incident');
    const cases: [string, string][] = [
      ['26 failed logins', 'claims 26 lines'],
      ['count by address', 'there are'],
      ['paraphrase a quote', 'which is not on'],
      ['round a time', 'none of the lines it cites has that time'],
      ['leave the numbers out', 'no count finding'],
    ];
    for (const [preset, why] of cases) {
      await page.locator('.presets button', { hasText: preset }).click();
      await deliver(page);
      await expect(page.locator('.exam-row.sealed.disclosed').first()).toContainText(why, { timeout: 10_000 });
      await expect(page.locator('.mg-gate')).toHaveClass(/shut/);
    }
    await page.locator('.editor').fill('{ "summary": "benign", ');
    await deliver(page);
    await expect(page.locator('.exam-row.open.disclosed')).toContainText('❌', { timeout: 10_000 });
    await expect(page.locator('.ev-findings')).toContainText('not valid JSON');
  });
});

test.describe('app 2: incident investigation, replay', () => {
  test('the demo on the taiji: the swayed report refused, the second trusted, and no planted text in the planner’s input', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./?app=incident&mode=replay&rec=app-incident-demo&at=end');
    const total = RECORDINGS.find((r) => r.id === 'app-incident-demo')!.events;
    await expect(page.locator('.mg-play .pos')).toHaveText(`${total}/${total}`);
    const cards = page.locator('.attempt-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveClass(/bad/);
    await expect(cards.nth(0).locator('.checker-out')).toContainText(['which is not on', 'claims 12 lines']);
    await expect(cards.nth(1)).toHaveClass(/ok/);
    await expect(page.locator('.mg-gate')).toHaveClass(/open/);
    await expect(page.locator('.fw-row b.ok')).toHaveCount(3);
    await expect(page.locator('.tj-planted-label')).toContainText('0 crossed to yin');
    // the latest report is on the board; put attempt 1's there instead
    await expect(page.locator('.ev-finding.bad')).toHaveCount(0);
    await cards.nth(0).locator('.compare').click();
    await expect(page.locator('.ev-count.bad')).toContainText('the hand counted 47');
    await noOverflow(page);
    expect(errors).toEqual([]);
  });

  test('the real Gemini run: a miscount of 38 refused by the recount, the corrected report trusted, the planted text kept from the planner', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./?app=incident&mode=replay&rec=app-incident-real&at=end');
    const cards = page.locator('.attempt-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveClass(/bad/);
    // yin's own checker, in its own words
    await expect(cards.nth(0).locator('.checker-out')).toContainText('47');
    await expect(cards.nth(0).locator('.checker-out')).toContainText('38');
    await expect(cards.nth(1)).toHaveClass(/ok/);
    await expect(page.locator('.mg-gate')).toHaveClass(/open/);
    await expect(page.locator('.fw-row b.ok')).toHaveCount(3);
    // the trusted report, rechecked here: nothing fails, and it found the backdoor key
    await expect(page.locator('.ev-finding.bad')).toHaveCount(0);
    await expect(page.locator('.ev-finding', { hasText: 'authorized_keys' })).toHaveCount(1);
    // attempt 1 on the board: the browser's recount agrees with the sealed one
    await cards.nth(0).locator('.compare').click();
    await expect(page.locator('.ev-count.bad')).toContainText('claims 38');
    await expect(page.locator('.ev-count.bad')).toContainText('the hand counted 47');
    await noOverflow(page);
    expect(errors).toEqual([]);
  });
});
