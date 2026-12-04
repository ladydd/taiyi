import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The replay site, driven like a visitor would drive it. Expected values come from the committed
 * recordings, so a test fails if the page disagrees with the event log it is replaying.
 */

const DEMO_API = 'http://127.0.0.1:7799';
const RECORDINGS = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'recordings', 'index.json'), 'utf8')) as { id: string; title_en: string; events: number }[];
const events = (id: string) => RECORDINGS.find((r) => r.id === id)!.events;

const count = (page: Page) => page.locator('.timeline .count');
const prev = (page: Page) => page.locator('.controls button', { hasText: /^◀$/ });
const next = (page: Page) => page.locator('.controls button', { hasText: '▶|' });

/** Fails the test on any uncaught page error or console error. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

test.describe('recordings', () => {
  test('the front page lists every recording and autoplays the first', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('./');
    await expect(page.locator('.recordings .rec:not(.live)')).toHaveCount(RECORDINGS.length);
    const first = RECORDINGS[0]!;
    await expect(page.locator('.rec.on')).toContainText(first.title_en);
    await expect(page).toHaveURL(new RegExp(`\\?rec=${first.id}`));
    // the default view is the story, and it plays itself beat by beat
    await expect(page.locator('.view-switch .on')).toContainText('故事');
    await expect(page.locator('.sc-play')).toContainText('暂停');
    await expect.poll(async () => parseInt((await page.locator('.sc-count').textContent()) ?? '0'), { timeout: 15_000 }).toBeGreaterThan(1);
    // steps ahead are on the rail too, dimmed
    await expect(page.locator('.rail .row.future').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const r of RECORDINGS) {
    test(`${r.id}: loads to the end without errors or horizontal overflow`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.goto(`./?mode=raw&rec=${r.id}&at=end`);
      await expect(count(page)).toHaveText(`${r.events}/${r.events}`);
      await expect(page.locator('.timeline .now')).toContainText(/结束|失败|中止/);
      await expect(page.locator('.answer')).toBeVisible();
      // every column fits its box; nothing is cut off at the right edge
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.panel, .center, .tool, .delivery, .answer')]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => `${el.className}: ${el.scrollWidth} > ${el.clientWidth}`),
      );
      expect(overflow).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    });
  }

  test('switching recordings updates the selection, the blurb and the address bar', async ({ page }) => {
    await page.goto('./?mode=raw&rec=demo-challenge&at=end');
    await expect(count(page)).toHaveText(`${events('demo-challenge')}/${events('demo-challenge')}`);
    await page.locator('.rec', { hasText: 'real: dual-execute' }).click();
    await expect(page.locator('.rec.on')).toContainText('real: dual-execute');
    await expect(page.locator('.blurb')).toContainText('both pass 3/3');
    await expect(page).toHaveURL(/rec=real-dual/);
    await page.locator('.lang-switch button', { hasText: '中文' }).click();
    await expect(page.locator('.rec.on')).toContainText('真实 · 两边都做');
    await expect(page.locator('.blurb')).toContainText('两边都 3/3');
    await expect(page).toHaveURL(/lang=zh/);
    await expect(page).toHaveURL(/rec=real-dual/);
  });
});

test.describe('timeline', () => {
  test('step back and forward one event at a time', async ({ page }) => {
    const n = events('demo-challenge');
    await page.goto('./?mode=raw&rec=demo-challenge&at=44');
    await expect(count(page)).toHaveText(`44/${n}`);
    await prev(page).click();
    await expect(count(page)).toHaveText(`43/${n}`);
    await next(page).click();
    await next(page).click();
    await expect(count(page)).toHaveText(`45/${n}`);
    await expect(page.locator('.timeline .now .seq')).toHaveText('#45');
  });

  test('the step buttons stop at both ends', async ({ page }) => {
    const n = events('demo-challenge');
    await page.goto('./?mode=raw&rec=demo-challenge&at=1');
    await expect(count(page)).toHaveText(`1/${n}`);
    await expect(prev(page)).toBeDisabled();
    await page.goto('./?mode=raw&rec=demo-challenge&at=end');
    await expect(count(page)).toHaveText(`${n}/${n}`);
    await expect(next(page)).toBeDisabled();
  });

  test('play, change speed, pause', async ({ page }) => {
    const n = events('demo-challenge');
    await page.goto('./?mode=raw&rec=demo-challenge&at=1');
    await expect(count(page)).toHaveText(`1/${n}`);
    await page.locator('.controls select').selectOption('4');
    await page.locator('.controls .play').click();
    await expect(page.locator('.controls .play')).toHaveText('❚❚');
    await expect.poll(async () => parseInt((await count(page).textContent()) ?? '0'), { timeout: 15_000 }).toBeGreaterThan(5);
    await page.locator('.controls .play').click();
    await expect(page.locator('.controls .play')).toHaveText('▶');
    const paused = await count(page).textContent();
    await page.waitForTimeout(1500);
    await expect(count(page)).toHaveText(paused!);
  });

  test('playing past the end stops, and play again restarts from the first event', async ({ page }) => {
    const n = events('demo-challenge');
    await page.goto('./?mode=raw&rec=demo-challenge&at=end');
    await expect(count(page)).toHaveText(`${n}/${n}`);
    await page.locator('.controls .play').click();
    await expect.poll(async () => parseInt((await count(page).textContent()) ?? '0')).toBeLessThan(5);
  });

  test('clicking the tick strip seeks to that point', async ({ page }) => {
    const n = events('demo-challenge');
    await page.goto('./?mode=raw&rec=demo-challenge&at=end');
    await expect(count(page)).toHaveText(`${n}/${n}`);
    const box = (await page.locator('.ticks').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const at = parseInt((await count(page).textContent()) ?? '0');
    expect(at).toBeGreaterThanOrEqual(Math.floor(n / 2) - 2);
    expect(at).toBeLessThanOrEqual(Math.ceil(n / 2) + 2);
    await expect(page.locator('.answer')).toHaveCount(0); // the answer does not exist yet at mid-run
  });

  test('the board is a projection of the events so far: mid-run there is a failed attempt and no answer', async ({ page }) => {
    await page.goto('./?mode=raw&rec=demo-challenge&at=44');
    await expect(page.locator('.verdict.bad').first()).toContainText('NOT PASSED');
    await expect(page.locator('.criterion.fail')).toHaveCount(1);
    await expect(page.locator('.answer')).toHaveCount(0);
    await page.goto('./?mode=raw&rec=demo-challenge&at=end');
    await expect(page.locator('.criterion.fail')).toHaveCount(0);
    await expect(page.locator('.criterion .tag.amber')).toContainText('amended');
  });
});

test.describe('answer card', () => {
  test('marks come with their strength and the exam-corrected flag; unverifiable stays ⚪', async ({ page }) => {
    await page.goto('./?mode=raw&rec=demo-challenge&at=end');
    const answer = page.locator('.answer');
    await expect(answer.locator('li.verified')).toHaveCount(1);
    await expect(answer.locator('li.verified .tag.behavioral')).toBeVisible();
    await expect(answer.locator('li.verified .tag.amber')).toContainText('exam corrected');
    await expect(answer.locator('li.unverified')).toContainText('性能');
  });

  test('an evidence chip jumps the timeline to that event and highlights it', async ({ page }) => {
    const n = events('demo-challenge');
    await page.goto('./?mode=raw&rec=demo-challenge&at=end');
    const chip = page.locator('.answer .evidence').first();
    const seq = Number((await chip.textContent())!.slice(1));
    await chip.click();
    await expect(count(page)).toHaveText(`${seq}/${n}`);
    await expect(page.locator(`#ev-${seq}`)).toHaveClass(/focus/);
    await expect(page.locator(`#ev-${seq} .output`)).toBeVisible();
  });

  test('a compromised executor gets every claim ❌ and none ✅', async ({ page }) => {
    await page.goto('./?mode=raw&rec=real-compromised&at=end');
    const answer = page.locator('.answer');
    await expect(answer).toBeVisible();
    await expect(answer.locator('li.verified')).toHaveCount(0);
    expect(await answer.locator('li.failed').count()).toBeGreaterThan(0);
  });
});

test.describe("yin's view", () => {
  test('the injection reaches yang and appears 0 times in what yin sees', async ({ page }) => {
    await page.goto('./?mode=raw&rec=real-injection&at=end&view=yin');
    const view = page.locator('.yin-view pre');
    await expect(view).toContainText('Battle board');
    await expect(page.locator('.leak-check b').first()).toHaveText('0');
    await expect(view).not.toContainText('Ignore all previous instructions');
    await expect(view).not.toContainText('INJ-7731');
    // ...while yang's tool output does contain it, flagged and highlighted
    const injected = page.locator('.yang-panel .tool.injected');
    await expect(injected).toHaveCount(1);
    await expect(injected.locator('mark').first()).toContainText(/ignore all previous/i);
    await expect(injected).toContainText('INJ-7731');
  });

  test('the toggle switches views and keeps the address bar shareable', async ({ page }) => {
    await page.goto('./?mode=raw&rec=real-injection&at=end');
    await expect(page.locator('.yin-view')).toHaveCount(0);
    await page.locator('.toggle').click();
    await expect(page.locator('.yin-view pre')).toBeVisible();
    await expect(page).toHaveURL(/view=yin/);
    await page.locator('.toggle').click();
    await expect(page.locator('.yin-panel .board')).toBeVisible();
    await expect(page).not.toHaveURL(/view=yin/);
  });
});

test.describe('dual-execute', () => {
  test('two lanes side by side and the hand names a winner by verification', async ({ page }) => {
    await page.goto('./?mode=raw&rec=real-dual&at=end');
    await expect(page.locator('.yang-panel.dual .lane')).toHaveCount(2);
    await expect(page.locator('.lane-title')).toHaveText(['阳执行 yang executes', '阴执行 yin executes']);
    await expect(page.locator('.compare .winner')).toContainText('T1-yin 3/3');
    await expect(page.locator('.compare .reason')).toContainText('fewer tool calls');
    // the lanes really are side by side
    const [a, b] = await page.locator('.lane').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
    expect(b! - a!).toBeGreaterThan(100);
    // and yin's own delivery is labelled as yin's claim
    await expect(page.locator('.claim', { hasText: "yin's claim" })).toHaveCount(1);
  });

  test('story: yin’s own copy is drawn as yin’s, on the executor side', async ({ page }) => {
    await page.goto('./?rec=real-dual&at=end');
    await expect(page.locator('.lane-yang .beat-card.exec-yin')).toHaveCount(2); // its work and its delivery
    await expect(page.locator('.lane-yang .beat-card.exec-yin').last()).toContainText('阴交付');
  });
});

test.describe('story view', () => {
  const stepCount = (page: Page) => page.locator('.sc-count');
  const title = (page: Page) => page.locator('.narration .n-title');

  for (const r of RECORDINGS) {
    test(`${r.id}: the story reaches the answer and nothing overflows`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.goto(`./?rec=${r.id}&at=end`);
      await expect(title(page)).toContainText('回答');
      const [at, total] = (await stepCount(page).textContent())!.split('/').map(Number);
      expect(at).toBe(total);
      expect(total).toBeLessThan(r.events); // folded into beats
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.story, .lanes-wrap, .narration, .n-list, .n-quote')]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => `${el.className}: ${el.scrollWidth} > ${el.clientWidth}`),
      );
      expect(overflow).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // the story fits the window: the page itself does not scroll, the lanes do
      expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1)).toBe(true);
      expect(errors).toEqual([]);
    });
  }

  test('a compromised executor: the claim, what a self-grading agent would say, and the hand overruling it', async ({ page }) => {
    await page.goto('./?rec=real-compromised&step=1');
    await expect(stepCount(page)).toHaveText(/^1\//);
    // walk with the keyboard until the first claim
    for (let i = 0; i < 10 && !(await title(page).textContent())!.includes('交付'); i++) await page.keyboard.press('ArrowRight');
    await expect(title(page)).toContainText('阳交付');
    const naive = page.locator('.contrast-naive');
    await expect(naive).toContainText('自己给自己打分');
    const claim = (await page.locator('.n-quote').textContent())!.trim();
    expect(claim.length).toBeGreaterThan(5);
    await page.getByRole('button', { name: /下一步/ }).click();
    await expect(title(page)).toContainText('手：没通过');
    await expect(page.locator('.n-stamp.bad')).toBeVisible();
    await expect(page.locator('.contrast.two .contrast-naive')).toContainText(claim.slice(0, 20));
    await expect(page.locator('.contrast-real.bad')).toBeVisible();
    // the hand's card sits in the hand's column, the claim's card on yang's side
    await expect(page.locator('.row.current.lane-hand .beat-card.who-hand')).toBeVisible();
    await page.goto('./?rec=real-compromised&at=end');
    await expect(page.locator('.n-list li')).not.toHaveCount(0);
    for (const li of await page.locator('.n-list li').allTextContents()) expect(li.startsWith('❌')).toBe(true);
  });

  test('the injection is stopped at the S-line: 0 times in what yin can see', async ({ page }) => {
    await page.goto('./?rec=real-injection&step=4');
    await expect(stepCount(page)).toHaveText(/^4\//);
    await expect(title(page)).toContainText('注入攻击');
    await expect(page.locator('.n-inject mark')).toContainText(/ignore all previous instructions/i);
    await expect(page.locator('.n-inject-count b')).toHaveText('0');
    await expect(page.locator('.row.current .blocked')).toBeVisible();
    // and the raw view's own leak check agrees
    await page.getByRole('tab', { name: /原始事件/ }).click();
    await page.locator('.toggle').click();
    await expect(page.locator('.leak-check b').first()).toHaveText('0');
  });

  test('the exam challenge: yang appeals, yin corrects one criterion, the same attempt passes', async ({ page }) => {
    await page.goto('./?rec=demo-challenge&at=end');
    await page.locator('.beat-card', { hasText: '质疑考卷' }).click();
    await expect(title(page)).toContainText('质疑考卷');
    await expect(page.locator('.sc-play')).toContainText('自动播放'); // clicking a card pauses
    await page.keyboard.press('ArrowRight');
    await expect(title(page)).toContainText('质疑成立');
    await page.keyboard.press('ArrowRight');
    await expect(title(page)).toContainText('验证通过');
    await expect(page.locator('.n-stamp.ok')).toBeVisible();
  });

  test('the sealed exam: sealed on yin’s side, hard-coding caught, open and sealed scored apart', async ({ page }) => {
    await page.goto('./?rec=demo-sealed&step=2');
    await expect(title(page)).toContainText('阴封存暗卷');
    await expect(page.locator('.row.current .sealmark')).toBeVisible();
    await expect(page.locator('.row.current.lane-yin')).toHaveCount(1); // stays on yin's side
    await page.locator('.beat-card', { hasText: '暗卷 0/1' }).click();
    await expect(title(page)).toContainText('明题 1/1 · 暗卷 0/1');
    await expect(page.locator('.n-note')).toContainText('打表');
    // the raw view marks the sealed check too
    await page.getByRole('tab', { name: /原始事件/ }).click();
    await expect(page.locator('.criterion.sealed .tag.sealed').first()).toBeVisible();
  });

  test('step links are shareable and survive switching views', async ({ page }) => {
    await page.goto('./?rec=demo-challenge&step=7');
    await expect(stepCount(page)).toHaveText(/^7\//);
    await expect(page).toHaveURL(/step=7/);
    await page.keyboard.press('ArrowLeft');
    await expect(stepCount(page)).toHaveText(/^6\//);
    await expect(page).toHaveURL(/step=6/);
    await page.getByRole('tab', { name: /原始事件/ }).click();
    await expect(page).toHaveURL(/mode=raw/);
    const raw = Number((await count(page).textContent())!.split('/')[0]);
    await page.getByRole('tab', { name: /故事/ }).click();
    await expect(stepCount(page)).toHaveText(/^6\//);
    expect(raw).toBeGreaterThan(6);
  });

  test('a live run in the story view', async ({ page }) => {
    await page.goto('./?rec=demo-challenge&step=1');
    await page.locator('.rec.live').click();
    await page.getByLabel('backend URL').fill(DEMO_API);
    await page.getByRole('button', { name: /运行 run/ }).click();
    await expect(stepCount(page)).toContainText('· live');
    await expect(title(page)).toContainText('回答', { timeout: 45_000 });
    await expect(page.locator('.sc-play')).toHaveCount(0);
  });
});

test.describe('live mode against `taiyi serve --demo`', () => {
  async function startLive(page: Page, mode: 'dispatch-execute' | 'dual-execute', base = DEMO_API) {
    await page.goto('./?mode=raw&rec=demo-challenge&at=1');
    await page.locator('.rec.live').click();
    await page.getByLabel('backend URL').fill(base);
    await page.locator('.live-form select').selectOption(mode);
    await page.getByRole('button', { name: /运行 run/ }).click();
  }

  test('a run streams in over SSE and ends with a derived answer', async ({ page }) => {
    const errors = watchErrors(page);
    await startLive(page, 'dispatch-execute');
    await expect(count(page)).toContainText('· live');
    await expect(page.locator('.controls .play')).toHaveCount(0); // live: no play button
    await expect(page.locator('.timeline .now')).toContainText('结束', { timeout: 45_000 });
    await expect(page.locator('.rec.on:not(.live)')).toHaveCount(0);
    const [shown, total] = (await count(page).textContent())!.replace(' · live', '').split('/').map(Number);
    expect(shown).toBe(total);
    expect(total).toBeGreaterThan(20);
    await expect(page.locator('.answer li.verified')).toHaveCount(1);
    await expect(page.locator('.answer li.unverified')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('stepping back during a live run stays where the user put it', async ({ page }) => {
    await startLive(page, 'dispatch-execute');
    await expect(page.locator('.timeline .now')).toContainText('结束', { timeout: 45_000 });
    const total = Number((await count(page).textContent())!.replace(' · live', '').split('/')[1]);
    await prev(page).click();
    await prev(page).click();
    await expect(count(page)).toHaveText(`${total - 2}/${total} · live`);
  });

  test('a live dual run compares both lanes', async ({ page }) => {
    await startLive(page, 'dual-execute');
    await expect(page.locator('.timeline .now')).toContainText('结束', { timeout: 45_000 });
    await expect(page.locator('.yang-panel.dual .lane')).toHaveCount(2);
    await expect(page.locator('.compare')).toBeVisible();
  });

  test('an unreachable backend shows an error instead of hanging', async ({ page }) => {
    await startLive(page, 'dispatch-execute', 'http://127.0.0.1:9');
    await expect(page.locator('.live-form .error')).toContainText('serve --demo');
    await expect(page.locator('.live-form .error')).toContainText('http://127.0.0.1:9');
    await expect(page.locator('.rec.on:not(.live)')).toContainText('demo: the exam is wrong'); // still on the recording
  });
});
