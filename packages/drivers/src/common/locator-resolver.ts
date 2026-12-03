import type { Locator, Page } from "playwright-core";
import type { ResolvedLocator } from "@ai-qa/contracts";

export type VisualLocatorFallbackFn = (input: {
  page: Page;
  semanticTarget: string;
}) => Promise<ResolvedLocator | null>;

export interface ResolvedElementResult {
  locator: Locator;
  resolved: ResolvedLocator;
}

function escapeSingleQuotes(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/**
 * 根据已持久化的 ResolvedLocator 零 Token 还原 Playwright Locator。
 */
export function buildLocatorFromResolved(
  page: Page,
  resolved: ResolvedLocator
): Locator | null {
  if (resolved.strategy === "testid") {
    return page.getByTestId(resolved.locator);
  }
  if (resolved.strategy === "css") {
    return page.locator(resolved.locator).first();
  }
  if (resolved.strategy === "text") {
    return page.getByText(resolved.locator, { exact: false }).first();
  }
  if (resolved.strategy === "role") {
    const m = resolved.locator.match(/^getByRole\('([^']+)',\s*\{\s*name:\s*'([^']+)'\s*\}\)$/);
    if (m && m[1] && m[2]) {
      return page
        .getByRole(m[1] as Parameters<Page["getByRole"]>[0], { name: m[2] })
        .first();
    }
  }
  return null;
}

const ROLE_CANDIDATES: ReadonlyArray<Parameters<Page["getByRole"]>[0]> = [
  "button",
  "link",
  "textbox",
  "radio",
  "checkbox",
  "combobox"
];

/**
 * 子规格 02 第 3 节：双定位器解析与项目级锚点缓存。
 * 优先级：项目缓存 -> data-testid -> ARIA role+name -> placeholder/label -> text -> 视觉兜底。
 */
export class LocatorResolver {
  private readonly cache = new Map<string, ResolvedLocator>();
  private readonly visualFallback?: VisualLocatorFallbackFn | undefined;

  constructor(options: { visualFallback?: VisualLocatorFallbackFn | undefined } = {}) {
    this.visualFallback = options.visualFallback;
  }

  async resolve(
    page: Page,
    semanticTarget: string,
    cacheKeyPrefix: string
  ): Promise<ResolvedElementResult | null> {
    const cacheKey = `${cacheKeyPrefix}::${semanticTarget}`;

    // 0. Project anchor cache
    const cached = this.cache.get(cacheKey);
    if (cached) {
      const loc = buildLocatorFromResolved(page, cached);
      if (loc && (await loc.count().catch(() => 0)) > 0) {
        return {
          locator: loc,
          resolved: { ...cached, resolved_by: "cache" }
        };
      }
    }

    // 1. Direct CSS selector escape hatch (when caller explicitly passes css=...)
    if (semanticTarget.startsWith("css=")) {
      const css = semanticTarget.slice(4);
      const loc = page.locator(css).first();
      if ((await loc.count().catch(() => 0)) > 0) {
        const resolved: ResolvedLocator = {
          strategy: "css",
          locator: css,
          confidence: 0.99,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: loc, resolved };
      }
    }

    // 2. data-testid
    const byTestId = page.getByTestId(semanticTarget);
    if ((await byTestId.count().catch(() => 0)) > 0) {
      const resolved: ResolvedLocator = {
        strategy: "testid",
        locator: semanticTarget,
        confidence: 0.98,
        resolved_by: "ai"
      };
      this.cache.set(cacheKey, resolved);
      return { locator: byTestId.first(), resolved };
    }

    // 3. ARIA role + accessible name
    for (const role of ROLE_CANDIDATES) {
      const byRole = page.getByRole(role, { name: semanticTarget }).first();
      if ((await byRole.count().catch(() => 0)) > 0) {
        const resolved: ResolvedLocator = {
          strategy: "role",
          locator: `getByRole('${role}', { name: '${escapeSingleQuotes(semanticTarget)}' })`,
          confidence: 0.94,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: byRole, resolved };
      }
    }

    // 4. Placeholder / label match for inputs
    const byPlaceholder = page.getByPlaceholder(semanticTarget).first();
    if ((await byPlaceholder.count().catch(() => 0)) > 0) {
      const cssAttr = `[placeholder*="${semanticTarget.replace(/"/g, '\\"')}"]`;
      const resolved: ResolvedLocator = {
        strategy: "css",
        locator: cssAttr,
        confidence: 0.9,
        resolved_by: "ai"
      };
      this.cache.set(cacheKey, resolved);
      return { locator: byPlaceholder, resolved };
    }

    const byLabel = page.getByLabel(semanticTarget).first();
    if ((await byLabel.count().catch(() => 0)) > 0) {
      const resolved: ResolvedLocator = {
        strategy: "text",
        locator: semanticTarget,
        confidence: 0.88,
        resolved_by: "ai"
      };
      this.cache.set(cacheKey, resolved);
      return { locator: byLabel, resolved };
    }

    // 5. Visible text match
    const byText = page.getByText(semanticTarget, { exact: false }).first();
    if ((await byText.count().catch(() => 0)) > 0) {
      const resolved: ResolvedLocator = {
        strategy: "text",
        locator: semanticTarget,
        confidence: 0.84,
        resolved_by: "ai"
      };
      this.cache.set(cacheKey, resolved);
      return { locator: byText, resolved };
    }

    // 6. Visual model fallback (Midscene / VLM)
    if (this.visualFallback) {
      const visualRes = await this.visualFallback({ page, semanticTarget });
      if (visualRes) {
        const loc = buildLocatorFromResolved(page, visualRes);
        if (loc) {
          this.cache.set(cacheKey, visualRes);
          return { locator: loc, resolved: visualRes };
        }
      }
    }

    return null;
  }
}
