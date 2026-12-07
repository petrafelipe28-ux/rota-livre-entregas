import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  testMatch: ['password-recovery.spec.ts', 'auth-profile.spec.ts'],
  timeout: 90_000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:3198',
    launchOptions: { executablePath: process.env.CHROME_PATH },
  },
  projects: [1440, 390].map(width => ({ name: String(width), use: { viewport: { width, height: 960 } } })),
});
