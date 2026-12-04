import { defineConfig } from '@playwright/test';

/*
 * End-to-end tests of the replay site in a real browser.
 *
 * By default this builds the site, serves it with `vite preview` on 4173, and starts a scripted
 * backend (`taiyi serve --demo`, no API key) on 7799 for the live-mode tests.
 * VIZ_BASE_URL=https://ladydd.github.io/taiyi/ runs the same tests against the deployed site instead.
 *
 * Browser: the installed Edge on Windows (no download); elsewhere Playwright's Chromium
 * (`pnpm exec playwright install chromium`). Override with PW_CHANNEL.
 */

const deployed = process.env.VIZ_BASE_URL;
const DEMO_API = 'http://127.0.0.1:7799'; // the live-mode tests use the same address
const channel = process.env.PW_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: deployed ?? 'http://127.0.0.1:4173/',
    viewport: { width: 1600, height: 1000 },
    ...(channel ? { channel } : {}),
    // A public https page calling 127.0.0.1 needs the Local Network Access permission (Chrome/Edge 142+).
    // A visitor gets a prompt; the headless browser can't click it, so the deployed-site run grants it.
    ...(deployed ? { permissions: ['local-network-access'] } : {}),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    ...(deployed
      ? []
      : [
          {
            command: 'pnpm exec vite build && pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort',
            url: 'http://127.0.0.1:4173/',
            reuseExistingServer: false,
            timeout: 60_000,
          },
        ]),
    {
      command: 'pnpm taiyi serve --demo --port 7799',
      cwd: '../..',
      url: `${DEMO_API}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
