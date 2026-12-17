import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/**
 * The live desktop table layout proof (2026-12-17): one Desktop Chrome
 * project, one worker, no retry, the isolated spectator's session from the
 * shared global setup. Run only by post-deploy-e2e.yml's
 * desktop-table-layout-proof job after every client publish.
 */
export default defineConfig({
  ...base,
  webServer: undefined,
  testMatch: /production-desktop-table-layout\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: { ...base.use, trace: 'retain-on-failure', video: 'off' },
  projects: [{ name: 'chromium-desktop-table-layout', use: { ...devices['Desktop Chrome'] } }],
});
