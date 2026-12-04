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
    [...document.querySelectorAll<HTMLElement>('.appc .panel')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.className}: ${el.scrollWidth} > ${el.clientWidth}`),
  );
  expect(over).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.describe('app 1: data migration console', () => {
  test('the demo: attempt 1 is caught by sealed invariants, attempt 2 opens the release gate', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./?app=migrate&rec=app-migrate-demo');
    await expect(page.locator('.appc-pos')).toHaveText(`event ${RECORDINGS.find((r) => r.id === 'app-migrate-demo')!.events}/${RECORDINGS.find((r) => r.id === 'app-migrate-demo')!.events}`);
    const cards = page.locator('.attempt-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveClass(/bad/);
    await expect(cards.nth(0).locator('.claim')).toContainText('Ready to run on production');
    await expect(cards.nth(0).locator('li.fail')).toHaveCount(4);
    await expect(cards.nth(0).locator('li.fail .tag.sealed')).toHaveCount(4);
    await expect(cards.nth(1)).toHaveClass(/ok/);
    await expect(page.locator('.mig-gate')).toHaveClass(/open/);
    await expect(page.locator('.release:not(.secondary)')).toBeEnabled();
    await expect(page.locator('.mig-gate .hash')).toContainText(/sha256 [0-9a-f]{24}/);
    // the snapshot rows that trip migrations up are shown
    await expect(page.locator('.mig-table')).toContainText('no name, still has orders');
    await noOverflow(page);
    expect(errors).toEqual([]);
  });

  test('before the second verification the gate is shut, whatever was claimed', async ({ page }) => {
    await page.goto('./?app=migrate&rec=app-migrate-demo');
    await expect(page.locator('.mig-gate')).toHaveClass(/open/);
    // step back to just after the first verification
    for (let i = 0; i < 25; i++) await page.locator('.appc-play button', { hasText: '◀' }).click();
    await expect(page.locator('.mig-gate')).toHaveClass(/shut/);
    await expect(page.locator('.release:not(.secondary)')).toBeDisabled();
  });

  test('the real Gemini run is released, and the S-line replay is one click away', async ({ page }) => {
    await page.goto('./?app=migrate&rec=app-migrate-real');
    await expect(page.locator('.mig-gate')).toHaveClass(/open/);
    await page.locator('.appc-proof').click();
    await expect(page).toHaveURL(/\?rec=app-migrate-real/);
    await expect(page.locator('.rec.on')).toContainText('migration: real Gemini');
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
