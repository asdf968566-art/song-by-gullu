import { defineConfig, devices } from '@playwright/test';

// Two fresh copies of the app: one for the API tests, one for the screen tests.
const server = (port: number) => ({
  command: `PORT=${port} node tests/server.mjs`,
  url: `http://localhost:${port}/api/health`,
  reuseExistingServer: false,
  timeout: 180_000,
  stdout: 'ignore' as const,
  stderr: 'pipe' as const,
});

export default defineConfig({
  testDir: 'tests',
  workers: 1,
  fullyParallel: false,
  timeout: 180_000,
  reporter: [['list']],
  use: { trace: 'off', screenshot: 'only-on-failure' },
  webServer: [server(8788), server(8789)],
  projects: [
    { name: 'api', testMatch: /api.*\.spec\.ts/, use: { baseURL: 'http://localhost:8788' } },
    { name: 'ui', testMatch: /ui\.spec\.ts/, use: { ...devices['Pixel 7'], baseURL: 'http://localhost:8789' } },
  ],
});
