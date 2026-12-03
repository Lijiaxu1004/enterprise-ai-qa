import type { Browser } from "playwright-core";
import type {
  DriverCapabilities,
  SessionHandle,
  SessionSpec
} from "@ai-qa/contracts";
import {
  type WebDriverInitOptions,
  WebPlaywrightDriver
} from "../web/web-playwright-driver.js";

export interface SmallTouchTargetFinding {
  label: string;
  width: number;
  height: number;
}

export interface OccludedInteractiveFinding {
  targetLabel: string;
  occludedByLabel: string;
  occludedByPosition: string;
}

export interface MobileGeometryReport {
  viewportWidth: number;
  scrollWidth: number;
  hasHorizontalOverflow: boolean;
  smallTouchTargets: SmallTouchTargetFinding[];
  occludedInteractives: OccludedInteractiveFinding[];
  smallTextCount: number;
}

const MOBILE_DEVICE_PROFILES: Record<
  string,
  {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
    userAgent: string;
  }
> = {
  "iPhone 14 Pro": {
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 3,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
  },
  "Pixel 7": {
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    userAgent:
      "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
  }
};

export class H5PlaywrightDriver extends WebPlaywrightDriver {
  private readonly deviceName: string;

  constructor(options: WebDriverInitOptions & { deviceName?: string | undefined }) {
    super(options, "h5-playwright");
    this.deviceName = options.deviceName ?? "iPhone 14 Pro";
  }

  override capabilities(): DriverCapabilities {
    return {
      ...super.capabilities(),
      touch: true,
      actions: [
        "navigate",
        "tap",
        "click",
        "type",
        "select",
        "swipe",
        "scroll",
        "wait",
        "back",
        "reload",
        "upload",
        "assert",
        "probe"
      ]
    };
  }

  protected override buildContextOptions(
    spec: SessionSpec
  ): Parameters<Browser["newContext"]>[0] {
    const devKey = spec.perturbation?.device ?? this.deviceName;
    const profile =
      MOBILE_DEVICE_PROFILES[devKey] ?? MOBILE_DEVICE_PROFILES["iPhone 14 Pro"]!;

    return {
      ...super.buildContextOptions(spec),
      viewport: profile.viewport,
      deviceScaleFactor: profile.deviceScaleFactor,
      userAgent: profile.userAgent,
      hasTouch: true,
      isMobile: true
    };
  }

  /**
   * 子规格 02 第 6.2 节：移动端专项几何体检（<44x44 触控目标、横向溢出、悬浮层遮挡交互按钮、小字号）。
   */
  async inspectMobileGeometry(h: SessionHandle): Promise<MobileGeometryReport> {
    const { rt } = this.getRoleRuntime(h);
    return rt.page.evaluate(() => {
      const vw = window.innerWidth;
      const sw = document.documentElement.scrollWidth;
      const hasHorizontalOverflow = sw > vw + 1;

      const smallTouchTargets: SmallTouchTargetFinding[] = [];
      const occludedInteractives: OccludedInteractiveFinding[] = [];

      const clickables = Array.from(
        document.querySelectorAll("button, a, [role='button']")
      );

      for (const el of clickables) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;

        const label = (
          el.getAttribute("aria-label") ||
          el.textContent ||
          el.tagName
        ).trim();

        if (rect.width < 44 && rect.height < 44) {
          smallTouchTargets.push({
            label,
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          });
        }

        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        if (cx >= 0 && cx <= vw && cy >= 0 && cy <= window.innerHeight) {
          const topEl = document.elementFromPoint(cx, cy);
          if (topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el)) {
            const topStyle = window.getComputedStyle(topEl);
            const occludedByLabel = (
              topEl.getAttribute("aria-label") ||
              topEl.textContent ||
              topEl.tagName
            )
              .trim()
              .slice(0, 80);
            occludedInteractives.push({
              targetLabel: label,
              occludedByLabel,
              occludedByPosition: topStyle.position
            });
          }
        }
      }

      let smallTextCount = 0;
      const textEls = Array.from(document.querySelectorAll("p, span, div, li"));
      for (const el of textEls) {
        if (el.children.length > 0) continue;
        if (!el.textContent?.trim()) continue;
        const fs = Number.parseFloat(window.getComputedStyle(el).fontSize);
        if (Number.isFinite(fs) && fs < 12) {
          smallTextCount += 1;
        }
      }

      return {
        viewportWidth: vw,
        scrollWidth: sw,
        hasHorizontalOverflow,
        smallTouchTargets,
        occludedInteractives,
        smallTextCount
      };
    });
  }
}
