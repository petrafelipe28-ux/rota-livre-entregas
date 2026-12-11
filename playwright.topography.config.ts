import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/topography-integration',
  timeout: 120_000,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/topography-integration.json' }]],
  use: {
    baseURL: 'http://127.0.0.1:3197',
    actionTimeout: 12_000,
    reducedMotion: 'no-preference',
    serviceWorkers: 'block',
    launchOptions: { executablePath: process.env.CHROME_PATH, args: ['--enable-unsafe-swiftshader'] },
  },
  projects: [390, 768, 1024, 1440, 1920].map(width => ({ name: String(width), use: { viewport: { width, height: 960 } } })),
  webServer: {
    command: 'node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3197',
    url: 'http://127.0.0.1:3197/demo?mapa=guarulhos',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
