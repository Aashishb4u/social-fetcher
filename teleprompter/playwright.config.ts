import { defineConfig, devices } from "@playwright/test";

const PORT = 3107;

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  workers: 4,
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: { command: "npm start", env: { PORT: String(PORT) }, url: `http://localhost:${PORT}`, reuseExistingServer: false },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
});
