import { defineConfig } from '@playwright/test';

// Built-preview checks are separate: the development server intentionally does not register a worker.
process.env.MMG_PWA_TESTS = '1';
export default defineConfig({
    testDir: './e2e', testMatch: 'workshop-pwa.spec.js', workers: 1,
    use: {
        baseURL: 'http://127.0.0.1:5191', trace: 'retain-on-failure', screenshot: 'only-on-failure',
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
            ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } }
            : { channel: 'chrome' }),
    },
    webServer: {
        command: 'npm run preview -- --host 127.0.0.1 --port 5191',
        url: 'http://127.0.0.1:5191', reuseExistingServer: false,
    },
});
