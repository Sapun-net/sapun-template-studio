import { chromium } from 'playwright-core';

export function launchStudioBrowser(options = {}) {
  const executablePath = process.env.STUDIO_CHROMIUM_BIN;
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    ...(process.env.STUDIO_CHROMIUM_SANDBOX === '1' ? { chromiumSandbox: true } : {}),
    ...options,
  });
}

export function studioPython() {
  return process.env.STUDIO_PYTHON_BIN || 'python3';
}
