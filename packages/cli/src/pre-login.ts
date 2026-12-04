import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { launchHeadlessBrowser } from "@ai-qa/drivers";

export interface PreLoginOptions {
  baseUrl: string;
  username: string;
  password: string;
  storageStatePath: string;
}

export interface PreLoginResult {
  succeeded: boolean;
  captchaDetected: boolean;
  postLoginUrl: string;
  reason?: string | undefined;
}

/**
 * Performs standard username/password login once before persona exploration and
 * saves Playwright storageState for injection. Never attempts to bypass CAPTCHAs.
 */
export async function capturePreLoginStorageState(
  options: PreLoginOptions
): Promise<PreLoginResult> {
  mkdirSync(dirname(options.storageStatePath), { recursive: true });
  const browser = await launchHeadlessBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  try {
    await page.goto(options.baseUrl, { waitUntil: "networkidle", timeout: 25_000 }).catch(() => {});
    await page.waitForTimeout(800);

    // If password input isn't visible yet, look for a login trigger button/link
    let passInput = page.locator('input[type="password"]:visible').first();
    if ((await passInput.count()) === 0) {
      const loginTrigger = page
        .locator(
          'button:visible:has-text("登录"), a:visible:has-text("登录"), button:visible:has-text("Sign in"), button:visible:has-text("Login"), a:visible:has-text("Sign in")'
        )
        .first();
      if ((await loginTrigger.count()) > 0) {
        await loginTrigger.click().catch(() => {});
        await page.waitForTimeout(1200);
        passInput = page.locator('input[type="password"]:visible').first();
      }
    }

    const pageText = (await page.locator("body").innerText().catch(() => "")).slice(0, 1500);
    const hasCaptcha = /验证码|captcha|滑块验证|verify.*human|recaptcha|turnstile/i.test(pageText);
    if (hasCaptcha) {
      return {
        succeeded: false,
        captchaDetected: true,
        postLoginUrl: page.url(),
        reason: "CAPTCHA or anti-bot gate detected on login page; refusing to bypass"
      };
    }

    if ((await passInput.count()) === 0) {
      return {
        succeeded: false,
        captchaDetected: false,
        postLoginUrl: page.url(),
        reason: "Could not locate a visible password input on target page"
      };
    }

    const userInput = page
      .locator(
        'input[type="text"]:visible, input[type="email"]:visible, input[name*="user" i]:visible, input[name*="account" i]:visible, input[placeholder*="账号"]:visible, input[placeholder*="用户"]:visible, input[placeholder*="邮箱"]:visible, input[placeholder*="手机"]:visible'
      )
      .first();

    if ((await userInput.count()) > 0) {
      await userInput.fill(options.username);
    }
    await passInput.fill(options.password);

    const submitBtn = page
      .locator(
        'form button[type="submit"]:visible, button:visible:has-text("立即登录"), button:visible:has-text("登录并继续"), button:visible:has-text("登录"), button:visible:has-text("Sign in"), button:visible:has-text("Login")'
      )
      .last();

    if ((await submitBtn.count()) > 0) {
      await submitBtn.click();
    } else {
      await passInput.press("Enter");
    }

    await page.waitForTimeout(2500);
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await context.storageState({ path: options.storageStatePath });

    return {
      succeeded: true,
      captchaDetected: false,
      postLoginUrl: page.url()
    };
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}
