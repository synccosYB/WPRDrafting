import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
  webServer: {
    command: 'node e2e/fixture-server.ts',
    url: 'http://127.0.0.1:4173/health',
    env: {
      HOST: '127.0.0.1', PORT: '4173', NODE_ENV: 'test',
      RELEASE_COMMIT: process.env.RELEASE_COMMIT ?? 'local-test',
      SESSION_SECRET: 'isolated-playwright-session-secret-for-ci',
    },
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 } } },
  ],
});
