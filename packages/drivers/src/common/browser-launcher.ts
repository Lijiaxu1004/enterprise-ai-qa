import { existsSync } from "node:fs";
import { chromium, type Browser, type LaunchOptions } from "playwright-core";

const COMMON_SYSTEM_BROWSERS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
];

export function resolveLocalBrowserExecutable(): string | undefined {
  const fromEnv = process.env["AI_QA_BROWSER_EXECUTABLE"];
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }
  for (const candidate of COMMON_SYSTEM_BROWSERS) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export async function launchHeadlessBrowser(
  extraOptions: Partial<LaunchOptions> = {}
): Promise<Browser> {
  const baseArgs = [
    "--disable-dev-shm-usage",
    "--no-sandbox",
    ...(extraOptions.args ?? [])
  ];

  // 1. Explicit env executable or bundled Playwright binary if present
  const envExe = process.env["AI_QA_BROWSER_EXECUTABLE"];
  if (envExe && existsSync(envExe)) {
    return chromium.launch({
      headless: true,
      ...extraOptions,
      executablePath: envExe,
      args: baseArgs
    });
  }

  try {
    return await chromium.launch({
      headless: true,
      ...extraOptions,
      args: baseArgs
    });
  } catch {
    // 2. Fallback to system installed Chrome / Edge on developer workstations
    const localExe = resolveLocalBrowserExecutable();
    if (!localExe) {
      throw new Error(
        "No Playwright Chromium or system Chrome/Edge executable found. Set AI_QA_BROWSER_EXECUTABLE or install Playwright browsers."
      );
    }
    return chromium.launch({
      headless: true,
      ...extraOptions,
      executablePath: localExe,
      args: baseArgs
    });
  }
}
