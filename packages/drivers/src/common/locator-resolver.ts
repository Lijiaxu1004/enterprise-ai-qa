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

function buildCandidateTargets(raw: string): string[] {
  const candidates = new Set<string>();
  const trimmed = raw.trim();
  if (!trimmed) return [];
  candidates.add(trimmed);

  // Strip trailing parenthetical annotations like "姓名输入框（坐标约535,331）" or "Login (top right)"
  const noParens = trimmed.replace(/[（(][^）)]*[）)]\s*$/g, "").trim();
  if (noParens) candidates.add(noParens);

  // Strip common Chinese/English UI widget type suffixes like "注册并登录按钮" -> "注册并登录", "姓名输入框" -> "姓名"
  const suffixRe =
    /(?:按钮|输入框|文本框|下拉框|选择框|菜单项|菜单|链接|图标|选项|卡片|button|btn|input|textbox|field|select|link)$/i;
  for (const base of Array.from(candidates)) {
    const stripped = base.replace(suffixRe, "").trim();
    if (stripped.length >= 1) {
      candidates.add(stripped);
    }
  }
  return Array.from(candidates);
}

/**
 * 子规格 02 第 3 节：双定位器解析与项目级锚点缓存。
 * 优先级：项目缓存 -> ref/css -> data-testid -> ARIA role+name -> placeholder/label/data-aiqa-label -> text -> 视觉兜底。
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

    // 1. Direct CSS selector or data-aiqa-ref escape hatch (css=... or ref=e0 / e0)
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

    const refMatch = semanticTarget.trim().match(/^(?:ref=)?\[?(e\d+)\]?$/i);
    if (refMatch?.[1]) {
      const refCss = `[data-aiqa-ref="${refMatch[1].toLowerCase()}"]`;
      const loc = page.locator(refCss).first();
      if ((await loc.count().catch(() => 0)) > 0) {
        const resolved: ResolvedLocator = {
          strategy: "css",
          locator: refCss,
          confidence: 0.98,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: loc, resolved };
      }
    }

    const candidates = buildCandidateTargets(semanticTarget);

    for (const candidate of candidates) {
      // 2. data-testid
      const byTestId = page.getByTestId(candidate);
      if ((await byTestId.count().catch(() => 0)) > 0) {
        const resolved: ResolvedLocator = {
          strategy: "testid",
          locator: candidate,
          confidence: 0.98,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: byTestId.first(), resolved };
      }

      // 3. ARIA role + accessible name
      for (const role of ROLE_CANDIDATES) {
        const byRole = page.getByRole(role, { name: candidate }).first();
        if ((await byRole.count().catch(() => 0)) > 0) {
          const resolved: ResolvedLocator = {
            strategy: "role",
            locator: `getByRole('${role}', { name: '${escapeSingleQuotes(candidate)}' })`,
            confidence: 0.94,
            resolved_by: "ai"
          };
          this.cache.set(cacheKey, resolved);
          return { locator: byRole, resolved };
        }
      }

      // 4. Placeholder / label / inferred data-aiqa-label match for inputs & buttons
      const byPlaceholder = page.getByPlaceholder(candidate).first();
      if ((await byPlaceholder.count().catch(() => 0)) > 0) {
        const cssAttr = `[placeholder*="${candidate.replace(/"/g, '\\"')}"]`;
        const resolved: ResolvedLocator = {
          strategy: "css",
          locator: cssAttr,
          confidence: 0.9,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: byPlaceholder, resolved };
      }

      const byLabel = page.getByLabel(candidate).first();
      if ((await byLabel.count().catch(() => 0)) > 0) {
        const resolved: ResolvedLocator = {
          strategy: "text",
          locator: candidate,
          confidence: 0.88,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: byLabel, resolved };
      }

      const escapedAttr = candidate.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const byInferred = page.locator(`[data-aiqa-label*="${escapedAttr}" i]:visible`).first();
      if ((await byInferred.count().catch(() => 0)) > 0) {
        const resolved: ResolvedLocator = {
          strategy: "css",
          locator: `[data-aiqa-label*="${escapedAttr}" i]`,
          confidence: 0.87,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: byInferred, resolved };
      }

      // 5. Visible text match
      const byText = page.getByText(candidate, { exact: false }).first();
      if ((await byText.count().catch(() => 0)) > 0) {
        const resolved: ResolvedLocator = {
          strategy: "text",
          locator: candidate,
          confidence: 0.84,
          resolved_by: "ai"
        };
        this.cache.set(cacheKey, resolved);
        return { locator: byText, resolved };
      }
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
