import { defineConfig } from '@playwright/test';

const PORT = 4173, DIST_PORT = 4174;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  reporter: 'list',
  projects: [
    // The dev server, with the fixture readout.
    { name: 'dev', testIgnore: /csp\.spec\.ts$/, use: { baseURL: `http://localhost:${PORT}` } },
    // The built page from web/dist, served with the edge's own response headers.
    { name: 'dist', testMatch: /csp\.spec\.ts$/, use: { baseURL: `http://localhost:${DIST_PORT}` } },
  ],
  webServer: [
    {
      command: `pnpm exec vite --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `pnpm exec vite build && node e2e/serve-dist.ts ${DIST_PORT}`,
      url: `http://localhost:${DIST_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
