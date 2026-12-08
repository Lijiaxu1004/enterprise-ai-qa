import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import type {
  A11yNode,
  Action,
  ActionResult,
  ConsoleEntry,
  Driver,
  DriverCapabilities,
  DriverKind,
  NetworkEntry,
  Observation,
  ObserveOptions,
  Outcome,
  Perturbation,
  RegressionScript,
  ReplayOptions,
  ReplayResult,
  ResolvedLocator,
  ScriptMeta,
  SessionArtifacts,
  SessionHandle,
  SessionSpec,
  Step
} from "@ai-qa/contracts";
import { launchHeadlessBrowser } from "../common/browser-launcher.js";
import {
  buildLocatorFromResolved,
  LocatorResolver,
  type VisualLocatorFallbackFn
} from "../common/locator-resolver.js";
import {
  classifyBrowserOutcome,
  redactSensitiveText
} from "../common/outcome-classifier.js";

export type ProbeRunnerFn = (probeName: string) => Promise<unknown>;

export interface WebDriverInitOptions {
  artifactsDir: string;
  visualFallback?: VisualLocatorFallbackFn | undefined;
  probeRunner?: ProbeRunnerFn | undefined;
  redactSecrets?: string[] | undefined;
  bridgeMocks?: Record<string, unknown> | undefined;
  viewport?: { width: number; height: number } | undefined;
}

interface RoleRuntime {
  role: string;
  context: BrowserContext;
  page: Page;
  tracePath: string;
  harPath: string;
  consoleQueue: ConsoleEntry[];
  networkQueue: NetworkEntry[];
  dialogQueue: string[];
  navigationQueue: string[];
  pendingRequests: number;
  sawAuth401: boolean;
}

interface ActiveWebSession {
  handle: SessionHandle;
  spec: SessionSpec;
  browser: Browser;
  roles: Map<string, RoleRuntime>;
  startedAtMs: number;
  lastActionAtMs: number;
  stepCounter: number;
  screenshots: string[];
  blockedEgressUrls: Set<string>;
}

const NETWORK_PRESETS: Record<
  NonNullable<Perturbation["network"]>,
  { offline: boolean; downloadThroughput: number; uploadThroughput: number; latency: number }
> = {
  fast: { offline: false, downloadThroughput: -1, uploadThroughput: -1, latency: 0 },
  "4g": {
    offline: false,
    downloadThroughput: (4 * 1024 * 1024) / 8,
    uploadThroughput: (3 * 1024 * 1024) / 8,
    latency: 40
  },
  slow_3g: {
    offline: false,
    downloadThroughput: (500 * 1024) / 8,
    uploadThroughput: (500 * 1024) / 8,
    latency: 400
  },
  offline_flap: {
    offline: false,
    downloadThroughput: (250 * 1024) / 8,
    uploadThroughput: (250 * 1024) / 8,
    latency: 600
  }
};

export class WebPlaywrightDriver implements Driver {
  public readonly kind: DriverKind;
  protected readonly sessions = new Map<string, ActiveWebSession>();
  protected readonly resolver: LocatorResolver;
  protected readonly options: WebDriverInitOptions;

  constructor(options: WebDriverInitOptions, kind: DriverKind = "web-playwright") {
    this.kind = kind;
    this.options = options;
    this.resolver = new LocatorResolver({
      visualFallback: options.visualFallback
    });
  }

  capabilities(): DriverCapabilities {
    return {
      visual: true,
      multiRole: true,
      networkThrottle: true,
      cpuThrottle: true,
      deviceEmulation: true,
      touch: false,
      clockControl: true,
      actions: [
        "navigate",
        "click",
        "type",
        "select",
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

  protected buildContextOptions(spec: SessionSpec): Parameters<Browser["newContext"]>[0] {
    return {
      viewport: this.options.viewport ?? { width: 1440, height: 900 },
      ...(spec.perturbation?.locale ? { locale: spec.perturbation.locale } : {}),
      ...(spec.perturbation?.timezone ? { timezoneId: spec.perturbation.timezone } : {}),
      ...(spec.perturbation?.colorScheme
        ? { colorScheme: spec.perturbation.colorScheme }
        : {})
    };
  }

  async open(spec: SessionSpec): Promise<SessionHandle> {
    const sessionId = `${spec.runId}_${spec.targetId}_r${spec.round}_${Date.now()}`;
    const traceDir = join(this.options.artifactsDir, "trace");
    const harDir = join(this.options.artifactsDir, "har");
    const shotsDir = join(this.options.artifactsDir, "shots");
    mkdirSync(traceDir, { recursive: true });
    mkdirSync(harDir, { recursive: true });
    mkdirSync(shotsDir, { recursive: true });

    const browser = await launchHeadlessBrowser();
    const baseOrigin = new URL(spec.baseUrl).origin;
    const allowedHosts = new Set<string>([
      new URL(spec.baseUrl).hostname,
      ...spec.egressAllowlist
    ]);
    const blockedEgressUrls = new Set<string>();
    const rolesMap = new Map<string, RoleRuntime>();

    const roleSpecs =
      spec.roles.length > 0
        ? spec.roles
        : [{ role: "default", auth: { type: "anonymous" as const } }];

    const startedAtMs = Date.now();

    for (const rSpec of roleSpecs) {
      const harPath = join(harDir, `${sessionId}_${rSpec.role}.har`);
      const tracePath = join(traceDir, `${sessionId}_${rSpec.role}.zip`);
      const ctxOpts = this.buildContextOptions(spec);

      const context = await browser.newContext({
        ...ctxOpts,
        recordHar: { path: harPath, mode: "minimal" },
        ...(rSpec.auth.type === "storage_state"
          ? { storageState: rSpec.auth.file }
          : {})
      });

      if (rSpec.auth.type === "storage_state") {
        const sessionJsonPath = `${rSpec.auth.file}.session.json`;
        if (existsSync(sessionJsonPath)) {
          const sessionEntries = readFileSync(sessionJsonPath, "utf8");
          await context.addInitScript(`
            (() => {
              try {
                const entries = ${sessionEntries};
                for (const [k, v] of entries) {
                  window.sessionStorage.setItem(k, v);
                }
              } catch {}
            })();
          `);
        }
      }

      if (this.options.bridgeMocks && Object.keys(this.options.bridgeMocks).length > 0) {
        const serializedMocks = JSON.stringify(this.options.bridgeMocks);
        await context.addInitScript(`
          (() => {
            const mocks = ${serializedMocks};
            for (const [k, v] of Object.entries(mocks)) {
              window[k] = v;
            }
          })();
        `);
      }

      await context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: false
      });

      await context.route("**/*", async (route) => {
        const reqUrl = route.request().url();
        if (
          reqUrl.startsWith("data:") ||
          reqUrl.startsWith("blob:") ||
          reqUrl.startsWith("about:") ||
          reqUrl.startsWith(baseOrigin)
        ) {
          await route.continue();
          return;
        }
        try {
          const parsed = new URL(reqUrl);
          if (allowedHosts.has(parsed.hostname)) {
            await route.continue();
            return;
          }
        } catch {
          // fall through to abort
        }
        blockedEgressUrls.add(reqUrl);
        await route.abort("blockedbyclient");
      });

      const page = await context.newPage();

      if (spec.perturbation?.network || spec.perturbation?.cpuSlowdown) {
        try {
          const cdp = await context.newCDPSession(page);
          if (spec.perturbation.network) {
            const preset = NETWORK_PRESETS[spec.perturbation.network];
            await cdp.send("Network.enable");
            await cdp.send("Network.emulateNetworkConditions", preset);
          }
          if (spec.perturbation.cpuSlowdown && spec.perturbation.cpuSlowdown > 1) {
            await cdp.send("Emulation.setCPUThrottlingRate", {
              rate: spec.perturbation.cpuSlowdown
            });
          }
        } catch {
          // Non-Chromium engines may not expose CDP throttling
        }
      }

      const runtime: RoleRuntime = {
        role: rSpec.role,
        context,
        page,
        tracePath,
        harPath,
        consoleQueue: [],
        networkQueue: [],
        dialogQueue: [],
        navigationQueue: [],
        pendingRequests: 0,
        sawAuth401: false
      };

      const secrets = this.options.redactSecrets ?? [];
      page.on("console", (msg) => {
        const type = msg.type();
        if (type === "error" || type === "warning") {
          runtime.consoleQueue.push({
            level: type === "error" ? "error" : "warn",
            text: redactSensitiveText(msg.text(), secrets),
            timestamp_ms: Date.now() - startedAtMs
          });
        }
      });

      page.on("pageerror", (err) => {
        runtime.consoleQueue.push({
          level: "pageerror",
          text: redactSensitiveText(err.message, secrets),
          timestamp_ms: Date.now() - startedAtMs
        });
      });

      page.on("request", () => {
        runtime.pendingRequests += 1;
      });
      page.on("requestfinished", () => {
        runtime.pendingRequests = Math.max(0, runtime.pendingRequests - 1);
      });
      page.on("requestfailed", () => {
        runtime.pendingRequests = Math.max(0, runtime.pendingRequests - 1);
      });

      page.on("response", (resp) => {
        const status = resp.status();
        const url = resp.url();
        const method = resp.request().method();
        if (status === 401 && url.includes("/api/")) {
          runtime.sawAuth401 = true;
        }
        if (url.includes("/api/") || status >= 400) {
          runtime.networkQueue.push({
            method,
            url: redactSensitiveText(url, secrets),
            status,
            count: 1
          });
        }
      });

      page.on("dialog", async (dialog) => {
        runtime.dialogQueue.push(`${dialog.type()}: ${dialog.message()}`);
        await dialog.accept().catch(() => undefined);
      });

      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) {
          runtime.navigationQueue.push(frame.url());
        }
      });

      await page.goto(spec.baseUrl, { waitUntil: "domcontentloaded" });
      rolesMap.set(rSpec.role, runtime);
    }

    const firstRole = roleSpecs[0]!.role;
    const handle: SessionHandle = {
      sessionId,
      driverKind: this.kind,
      targetId: spec.targetId,
      activeRole: firstRole
    };

    this.sessions.set(sessionId, {
      handle,
      spec,
      browser,
      roles: rolesMap,
      startedAtMs,
      lastActionAtMs: startedAtMs,
      stepCounter: 0,
      screenshots: [],
      blockedEgressUrls
    });

    return handle;
  }

  protected getRoleRuntime(h: SessionHandle, roleOverride?: string): {
    session: ActiveWebSession;
    rt: RoleRuntime;
  } {
    const session = this.sessions.get(h.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${h.sessionId}`);
    }
    const requestedRole = roleOverride ?? h.activeRole;
    const matched = session.roles.get(requestedRole);
    const effectiveRole = matched ? requestedRole : h.activeRole;
    const rt = matched ?? session.roles.get(h.activeRole) ?? session.roles.values().next().value;
    if (!rt) {
      throw new Error(`No registered role runtime in session ${h.sessionId}`);
    }
    session.handle.activeRole = effectiveRole;
    h.activeRole = effectiveRole;
    return { session, rt };
  }

  async observe(h: SessionHandle, opts: ObserveOptions = {}): Promise<Observation> {
    const { session, rt } = this.getRoleRuntime(h);
    const { page } = rt;

    const domSnapshot = await page.evaluate(() => {
      const interactives = Array.from(
        document.querySelectorAll(
          "a, button, input, textarea, select, [role='button'], [role='link'], [role='dialog']"
        )
      );
      const inferLabel = (el: Element): string => {
        const direct = (
          el.getAttribute("aria-label") ||
          (el as HTMLInputElement).placeholder ||
          ""
        ).trim();
        if (direct) return direct;

        const tag = el.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
          const id = el.getAttribute("id");
          if (id) {
            const linked = document.querySelector(`label[for="${CSS.escape(id)}"]`);
            if (linked?.textContent?.trim()) return linked.textContent.trim();
          }
          const parentLabel = el.closest("label");
          if (parentLabel?.textContent?.trim()) return parentLabel.textContent.trim();

          const prev = el.previousElementSibling;
          if (prev && prev.textContent?.trim() && prev.textContent.trim().length <= 40) {
            return prev.textContent.trim();
          }
          const container = el.parentElement;
          if (container) {
            const lbl = container.querySelector("label, .el-form-item__label, .ant-form-item-label");
            if (lbl?.textContent?.trim()) return lbl.textContent.trim();
          }
          const attrFallback = el.getAttribute("name") || el.getAttribute("id") || "";
          if (attrFallback) return attrFallback;
        }
        return (el.textContent || "").trim();
      };

      const nodes = interactives
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 2 && rect.height > 2;
        })
        .slice(0, 120)
        .map((el, idx) => {
        const rect = el.getBoundingClientRect();
        const htmlEl = el as HTMLElement & { disabled?: boolean; value?: string };
        const role =
          el.getAttribute("role") ??
          (el.tagName === "BUTTON"
            ? "button"
            : el.tagName === "A"
              ? "link"
              : el.tagName === "INPUT" || el.tagName === "TEXTAREA"
                ? "textbox"
                : el.tagName.toLowerCase());
        const name = inferLabel(el).replace(/\s+/g, " ").trim().slice(0, 120);
        const refId = `e${idx}`;
        el.setAttribute("data-aiqa-ref", refId);
        if (name) {
          el.setAttribute("data-aiqa-label", name);
        }
        return {
          role,
          name: name || refId,
          disabled: Boolean(htmlEl.disabled),
          ...(typeof htmlEl.value === "string" && htmlEl.value.length > 0
            ? { value: htmlEl.value.slice(0, 80) }
            : {}),
          bounds: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          }
        };
      });

      const visibleText = (document.body?.innerText ?? "").trim().slice(0, 4000);
      return { nodes, visibleText, title: document.title };
    });

    let screenshotRel: string | undefined;
    if (opts.includeScreenshot) {
      const shotFile = join(
        this.options.artifactsDir,
        "shots",
        `${h.sessionId}_obs_${Date.now()}.png`
      );
      await page.screenshot({ path: shotFile, fullPage: false });
      screenshotRel = relative(this.options.artifactsDir, shotFile).replace(/\\/g, "/");
      session.screenshots.push(screenshotRel);
    }

    const deltas = {
      console: rt.consoleQueue.splice(0),
      network: rt.networkQueue.splice(0),
      dialogs: rt.dialogQueue.splice(0),
      navigations: rt.navigationQueue.splice(0)
    };

    const a11yNodes: A11yNode[] = domSnapshot.nodes;

    return {
      url: page.url(),
      title: domSnapshot.title,
      ...(screenshotRel ? { screenshot: screenshotRel } : {}),
      a11yTree: a11yNodes,
      visibleText: domSnapshot.visibleText,
      pendingRequests: rt.pendingRequests,
      deltas,
      timing: {
        sinceLastActionMs: Date.now() - session.lastActionAtMs
      }
    };
  }

  /**
   * 站点路由与菜单自动发现：提取当前页面同源 <a href> 与常见菜单项路由，供全站覆盖巡检使用。
   */
  async discoverRoutes(h: SessionHandle, maxRoutes = 25): Promise<string[]> {
    const { rt } = this.getRoleRuntime(h);
    const { page } = rt;
    try {
      const routes = await page.evaluate((limit: number) => {
        const found = new Set<string>();
        const origin = window.location.origin;
        const addUrl = (rawHref: string | null) => {
          if (!rawHref) return;
          const trimmed = rawHref.trim();
          if (
            !trimmed ||
            trimmed === "#" ||
            trimmed.startsWith("javascript:") ||
            trimmed.startsWith("mailto:") ||
            trimmed.startsWith("tel:")
          ) {
            return;
          }
          try {
            const u = new URL(trimmed, window.location.href);
            if (u.origin !== origin) return;
            if (u.pathname.startsWith("/api/")) return;
            const normalized = `${u.pathname}${u.search}${u.hash.startsWith("#/") ? u.hash : ""}`;
            found.add(normalized || "/");
          } catch {
            // ignore invalid href
          }
        };

        addUrl(window.location.href);
        const anchors = Array.from(
          document.querySelectorAll("a[href], [data-href], [data-route]")
        );
        for (const el of anchors) {
          if (found.size >= limit) break;
          addUrl(
            el.getAttribute("href") ??
              el.getAttribute("data-href") ??
              el.getAttribute("data-route")
          );
        }
        return Array.from(found).slice(0, limit);
      }, maxRoutes);
      return routes;
    } catch {
      return [];
    }
  }

  async act(h: SessionHandle, action: Action): Promise<ActionResult> {
    const { session, rt } = this.getRoleRuntime(h, action.role);
    const { page } = rt;
    const stepIndex = session.stepCounter++;
    const tsMs = Date.now() - session.startedAtMs;

    const beforeAbs = join(
      this.options.artifactsDir,
      "shots",
      `${h.sessionId}_s${stepIndex}_before.png`
    );
    await page.screenshot({ path: beforeAbs, fullPage: false }).catch(() => undefined);
    const beforeRel = relative(this.options.artifactsDir, beforeAbs).replace(/\\/g, "/");
    session.screenshots.push(beforeRel);

    let resolved: ResolvedLocator | undefined;
    let driverErrorOutcome: Outcome | undefined;
    let envErrorOutcome: Outcome | undefined;
    let assertFailedDetail: string | undefined;

    try {
      const cachePrefix = `${session.spec.targetId}:${new URL(page.url()).pathname}`;

      if (action.action === "navigate") {
        const dest = action.target.startsWith("http")
          ? action.target
          : new URL(action.target, session.spec.baseUrl).toString();
        await page.goto(dest, { waitUntil: "domcontentloaded" });
      } else if (action.action === "back") {
        await page.goBack({ waitUntil: "domcontentloaded" });
      } else if (action.action === "reload") {
        await page.reload({ waitUntil: "domcontentloaded" });
      } else if (action.action === "wait") {
        const ms = Number(action.value ?? action.target);
        await page.waitForTimeout(Number.isFinite(ms) ? Math.min(ms, 10_000) : 500);
      } else if (action.action === "scroll" || action.action === "swipe") {
        const deltaY = action.target.toLowerCase().includes("up") ? -400 : 400;
        await page.mouse.wheel(0, deltaY);
      } else if (action.action === "probe") {
        if (!this.options.probeRunner) {
          envErrorOutcome = {
            kind: "env_error",
            code: "probe_failed",
            detail: "No probeRunner configured on driver"
          };
        } else {
          await this.options.probeRunner(action.target);
        }
      } else if (action.action === "assert") {
        const bodyText = await page.evaluate(() => document.body?.innerText ?? "");
        const expectedNeedle = action.value ?? action.target;
        if (!bodyText.includes(expectedNeedle)) {
          assertFailedDetail = `Expected page to contain "${expectedNeedle}"`;
        }
      } else if (
        action.action === "click" ||
        action.action === "tap" ||
        action.action === "type" ||
        action.action === "select"
      ) {
        const match = await this.resolver.resolve(page, action.target, cachePrefix);
        if (!match) {
          driverErrorOutcome = {
            kind: "driver_error",
            code: "locate_failed",
            detail: `Could not locate target "${action.target}"`
          };
        } else {
          resolved = match.resolved;
          if (action.action === "click" || action.action === "tap") {
            const isDisabled = await match.locator.isDisabled().catch(() => false);
            if (isDisabled) {
              assertFailedDetail = `Element "${action.target}" is disabled`;
            } else {
              await match.locator.click({ timeout: 5000 });
            }
          } else if (action.action === "type") {
            const val = action.value ?? "";
            if (action.inputMode === "append") {
              await match.locator.focus();
              await match.locator.type(val);
            } else {
              await match.locator.fill(val);
            }
          } else if (action.action === "select") {
            await match.locator.selectOption(action.value ?? "");
          }
        }
      } else {
        driverErrorOutcome = {
          kind: "driver_error",
          code: "action_not_supported",
          detail: `Action "${action.action}" is not supported by ${this.kind}`
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("Target closed") || msg.includes("Browser has been closed")) {
        driverErrorOutcome = { kind: "driver_error", code: "browser_crashed", detail: msg };
      } else {
        driverErrorOutcome = { kind: "driver_error", code: "locate_failed", detail: msg };
      }
    }

    await page.waitForTimeout(120).catch(() => undefined);
    session.lastActionAtMs = Date.now();

    const afterAbs = join(
      this.options.artifactsDir,
      "shots",
      `${h.sessionId}_s${stepIndex}_after.png`
    );
    await page.screenshot({ path: afterAbs, fullPage: false }).catch(() => undefined);
    const afterRel = relative(this.options.artifactsDir, afterAbs).replace(/\\/g, "/");
    session.screenshots.push(afterRel);

    const observation = await this.observe(h, { includeScreenshot: false });
    const outcome: Outcome =
      driverErrorOutcome ??
      envErrorOutcome ??
      classifyBrowserOutcome({
        consoleDeltas: observation.deltas.console,
        networkDeltas: observation.deltas.network,
        dialogs: observation.deltas.dialogs,
        visibleText: observation.visibleText ?? "",
        assertFailedDetail,
        authExpired: rt.sawAuth401
      });
    rt.sawAuth401 = false;

    const step: Step = {
      index: stepIndex,
      role: rt.role,
      action: action.action,
      target: action.target,
      value: action.value ?? null,
      timestamp_ms: tsMs,
      screenshot_before: beforeRel,
      screenshot_after: afterRel,
      ...(resolved ? { resolved } : {})
    };

    return {
      outcome,
      step,
      ...(resolved ? { resolved } : {}),
      observation
    };
  }

  /**
   * 确定性重放（Reproducer 使用）：优先走 step.resolved 零 Token 执行，失败后按 allowVisualHeal 自愈。
   */
  async replay(
    h: SessionHandle,
    steps: Step[],
    opts: ReplayOptions
  ): Promise<ReplayResult> {
    let healedCount = 0;
    let lastOutcome: Outcome = { kind: "ok" };

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const { rt } = this.getRoleRuntime(h, step.role);
      const { page } = rt;

      let executedViaResolved = false;

      if (
        step.resolved &&
        (step.action === "click" || step.action === "tap" || step.action === "type")
      ) {
        const directLoc = buildLocatorFromResolved(page, step.resolved);
        if (directLoc && (await directLoc.count().catch(() => 0)) > 0) {
          try {
            if (step.action === "type") {
              await directLoc.fill(step.value ?? "");
            } else {
              await directLoc.click({ timeout: 5000 });
            }
            executedViaResolved = true;
          } catch {
            executedViaResolved = false;
          }
        }
      }

      if (!executedViaResolved) {
        if (step.resolved && !opts.allowVisualHeal) {
          const obs = await this.observe(h);
          return {
            succeeded: false,
            failedStepIndex: i,
            healedCount,
            outcome: {
              kind: "driver_error",
              code: "locate_failed",
              detail: `Resolved locator failed without healing at step ${i}`
            },
            finalObservation: obs
          };
        }

        const actRes = await this.act(h, {
          ...(step.role ? { role: step.role } : {}),
          action: step.action,
          target: step.target,
          value: step.value
        });
        if (step.resolved && actRes.outcome.kind !== "driver_error") {
          healedCount += 1;
        }
        lastOutcome = actRes.outcome;
        if (actRes.outcome.kind === "driver_error" || actRes.outcome.kind === "env_error") {
          return {
            succeeded: false,
            failedStepIndex: i,
            healedCount,
            outcome: actRes.outcome,
            finalObservation: actRes.observation
          };
        }
      }
    }

    const finalObs = await this.observe(h);
    return {
      succeeded: true,
      failedStepIndex: null,
      healedCount,
      outcome: lastOutcome,
      finalObservation: finalObs
    };
  }

  exportScript(steps: Step[], meta: ScriptMeta): RegressionScript {
    const lines: string[] = [
      `// Auto-generated zero-token regression script by ai-qa`,
      `// Finding: ${meta.findingId} | Fingerprint: ${meta.fingerprint} | Run: ${meta.runId} (round ${meta.round})`,
      `import { test, expect } from "@playwright/test";`,
      ``,
      `test(${JSON.stringify(`${meta.fingerprint} ${meta.title}`)}, async ({ page }) => {`
    ];

    for (const s of steps) {
      if (s.action === "navigate") {
        lines.push(`  await page.goto(${JSON.stringify(s.target)});`);
      } else if (s.action === "click" || s.action === "tap") {
        const expr = s.resolved?.strategy === "role"
          ? `page.${s.resolved.locator}`
          : s.resolved?.strategy === "testid"
            ? `page.getByTestId(${JSON.stringify(s.resolved.locator)})`
            : s.resolved?.strategy === "css"
              ? `page.locator(${JSON.stringify(s.resolved.locator)})`
              : `page.getByText(${JSON.stringify(s.target)})`;
        lines.push(`  await ${expr}.first().click();`);
      } else if (s.action === "type") {
        const expr = s.resolved?.strategy === "css"
          ? `page.locator(${JSON.stringify(s.resolved.locator)})`
          : `page.getByPlaceholder(${JSON.stringify(s.target)})`;
        lines.push(`  await ${expr}.first().fill(${JSON.stringify(s.value ?? "")});`);
      } else if (s.action === "assert") {
        lines.push(
          `  await expect(page.locator("body")).toContainText(${JSON.stringify(s.value ?? s.target)});`
        );
      } else if (s.action === "wait") {
        lines.push(`  await page.waitForTimeout(${Number(s.value ?? 500)});`);
      }
    }

    lines.push(`});`, ``);

    return {
      fingerprint: meta.fingerprint,
      driverKind: this.kind,
      format: "playwright-ts",
      filename: `${meta.fingerprint}.spec.ts`,
      content: lines.join("\n")
    };
  }

  async close(h: SessionHandle): Promise<SessionArtifacts> {
    const session = this.sessions.get(h.sessionId);
    if (!session) {
      return {
        traces: [],
        videos: [],
        harFiles: [],
        screenshots: [],
        apiLogs: [],
        blockedEgressUrls: []
      };
    }

    const traces: string[] = [];
    const harFiles: string[] = [];

    try {
      for (const rt of session.roles.values()) {
        await rt.context.tracing.stop({ path: rt.tracePath }).catch(() => undefined);
        traces.push(relative(this.options.artifactsDir, rt.tracePath).replace(/\\/g, "/"));
        await rt.context.close().catch(() => undefined);
        harFiles.push(relative(this.options.artifactsDir, rt.harPath).replace(/\\/g, "/"));
      }
      await session.browser.close().catch(() => undefined);
    } finally {
      this.sessions.delete(h.sessionId);
    }

    return {
      traces,
      videos: [],
      harFiles,
      screenshots: [...session.screenshots],
      apiLogs: [],
      blockedEgressUrls: [...session.blockedEgressUrls]
    };
  }
}
