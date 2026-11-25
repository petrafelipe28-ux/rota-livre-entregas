import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  timeout: 60_000,
  workers: 1,
  use: {
    actionTimeout: 12_000,
    baseURL: 'http://127.0.0.1:3197',
    launchOptions: { executablePath: process.env.CHROME_PATH, args: ['--enable-unsafe-swiftshader'] },
  },
  projects: [1440, 390].map(width => ({ name: String(width), use: { viewport: { width, height: 960 } } })),
  webServer: {
    command: 'node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3197',
    url: 'http://127.0.0.1:3197/demo?mapa=guarulhos',
  },
});
