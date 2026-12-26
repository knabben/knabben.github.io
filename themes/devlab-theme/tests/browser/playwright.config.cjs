const { defineConfig } = require('@playwright/test');

const port = Number(process.env.BROWSER_TEST_PORT || 4174);
const baseURL = `http://127.0.0.1:${port}/smoke/`;

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/*.spec.cjs',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: 'list',
  use: {
    baseURL,
    viewport: { width: 1280, height: 900 },
    colorScheme: 'light',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: ['chromium', 'firefox', 'webkit'].map(browserName => ({
    name: browserName,
    use: {
      browserName,
      launchOptions: process.env[`PLAYWRIGHT_${browserName.toUpperCase()}_EXECUTABLE_PATH`]
        ? { executablePath: process.env[`PLAYWRIGHT_${browserName.toUpperCase()}_EXECUTABLE_PATH`] }
        : {},
    },
  })),
  webServer: {
    command: `python3 server.py --port ${port}`,
    cwd: __dirname,
    url: baseURL,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGINT', timeout: 1000 },
  },
});
