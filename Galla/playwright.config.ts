import { defineConfig, devices } from '@playwright/test';

// Two fresh copies of the app: one for the API tests, one for the phone screen tests.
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
  timeout: 90_000,
  expect: { timeout: 10_000 },
  use: { trace: 'off', screenshot: 'only-on-failure', actionTimeout: 15_000 },
  reporter: [['list']],
  webServer: [server(8798), server(8799)],
  projects: [
    { name: 'unit', testMatch: /unit\.spec\.ts/ },
    { name: 'api', testMatch: /api\.spec\.ts/, use: { baseURL: 'http://localhost:8798' } },
    { name: 'ui', testMatch: /ui\.spec\.ts/, use: { ...devices['Pixel 7'], baseURL: 'http://localhost:8799' } },
  ],
});
