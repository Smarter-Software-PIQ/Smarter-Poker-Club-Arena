import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/**
 * The live phone table proof (2026-12-26): a real phone profile in Chromium,
 * one worker, no retry, the isolated spectator's session from the shared
 * global setup. Run only by post-deploy-e2e.yml's desktop-table-layout-proof
 * job, after its desktop half, for every client publish.
 */
export default defineConfig({
  ...base,
  webServer: undefined,
  testMatch: /production-phone-table-layout\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: { ...base.use, trace: 'retain-on-failure', video: 'off' },
  projects: [
    {
      name: 'chromium-phone-table-layout',
      use: { ...devices['Pixel 7'], viewport: { width: 393, height: 852 } },
    },
  ],
});
