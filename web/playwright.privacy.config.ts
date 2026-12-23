import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// WII-6806. The built page against the real edge binary, under the edge's own policy and its own headers.
// The browser is told that miiror.com and every name under it is this machine, so every URL it asks for is a real miiror.com URL.
const here = fileURLToPath(new URL('.', import.meta.url));
const run = `${here}.edge-run`;
const PORT = 8443;
const REGIONS = ['us-west1', 'us-central1', 'us-east4', 'europe-west1', 'europe-north1', 'asia-northeast1', 'asia-southeast1'];

export default defineConfig({
  testDir: './privacy',
  testMatch: /\.spec\.ts$/,
  reporter: 'list',
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL: 'https://miiror.com',
    ignoreHTTPSErrors: true,
    launchOptions: { args: [`--host-resolver-rules=MAP miiror.com 127.0.0.1:${PORT}, MAP *.miiror.com 127.0.0.1:${PORT}, MAP * ~NOTFOUND`] },
  },
  webServer: {
    command: `node privacy/start-edge.ts && exec ${run}/edge`,
    url: `https://127.0.0.1:${PORT}/api/readout`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    cwd: here,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      LISTEN_ADDR: `127.0.0.1:${PORT}`,
      REDIRECT_ADDR: '127.0.0.1:8080',
      STATIC_DIR: `${here}dist`,
      TRACKERS_DIR: `${here}fixtures/trackers`,
      LOG_FILE: `${run}/requests.log`,
      COUNTS_FILE: `${run}/counts.json`,
      TLS_CERT_FILE: `${run}/cert.pem`,
      TLS_KEY_FILE: `${run}/key.pem`,
      ACME_HOSTS: 'miiror.com',
      DNS_A: '127.0.0.1',
      DNS_ADDR: '127.0.0.1:5354',
      TIMING_HOSTS: REGIONS.map((r) => `t-${r}.miiror.com`).join(','),
    },
  },
});
