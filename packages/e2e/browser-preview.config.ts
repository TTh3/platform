import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './browser-preview',
  workers: 1,
  timeout: 180_000,
  retries: 0,
  reporter: 'list',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure', serviceWorkers: 'block' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
