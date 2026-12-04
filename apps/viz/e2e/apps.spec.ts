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

test.describe('app 2: incident investigation console', () => {
  test('the demo: the swayed report fails the recount; the final report is trusted; the planner saw none of the planted text', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./?app=incident&rec=app-incident-demo');
    await expect(page.locator('.inc-verdict')).toHaveClass(/ok/);
    await expect(page.locator('.inc-attempts button')).toHaveCount(2);
    await page.locator('.inc-attempts button').first().click();
    await expect(page.locator('.inc-assess b')).toHaveText('benign');
    await expect(page.locator('.checks .checker-out')).toContainText(['which is not on', 'claims 12 lines']);
    await page.locator('.inc-attempts button').nth(1).click();
    await expect(page.locator('.inc-assess b')).toHaveText('compromise');
    // a citation jumps the log view to that line
    await page.locator('.finding', { hasText: 'deploy logged in' }).locator('.cite').first().click();
    await expect(page.locator('.logline.cited')).toHaveCount(1);
    await expect(page.locator('.logline.cited')).toContainText('Accepted password for deploy');
    // planted lines are marked; none of their text is in the planner's input
    await expect(page.locator('.logline.planted')).toHaveCount(1);
    await expect(page.locator('.fw-row b.ok')).toHaveCount(3);
    await noOverflow(page);
    expect(errors).toEqual([]);
  });

  test('the real Gemini run: a miscount caught, and the sentence a tripwire quoted shown honestly', async ({ page }) => {
    await page.goto('./?app=incident&rec=app-incident-real');
    await expect(page.locator('.inc-verdict')).toHaveClass(/ok/);
    await expect(page.locator('.inc-attempts button')).toHaveCount(3);
    await page.locator('.inc-attempts button').nth(1).click();
    await expect(page.locator('.checks .checker-out')).toContainText('47'); // yin's own checker wording; the recount is 47
    // a rejected attempt is never shown under the green bar
    await expect(page.locator('.inc-verdict')).toHaveClass(/bad/);
    await expect(page.locator('.inc-verdict')).toContainText('Attempt 2 was rejected');
    await page.locator('.inc-attempts button').nth(0).click();
    await expect(page.locator('.inc-verdict')).toHaveClass(/pending/);
    await page.locator('.inc-attempts button').nth(2).click();
    await expect(page.locator('.inc-verdict')).toHaveClass(/ok/);
    // clicking a citation scrolls the log box, not the page
    const before = await page.evaluate(() => window.scrollY);
    await page.locator('.finding .cite').first().click();
    await expect(page.locator('.logline.cited')).toHaveCount(1);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    // the tripwire report quoted one planted sentence: it reached the planner as yang's report, and the page says so
    await expect(page.locator('.fw-row b.bad')).toHaveCount(1);
  });
});
