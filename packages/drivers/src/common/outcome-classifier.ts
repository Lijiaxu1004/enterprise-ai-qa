import type { ConsoleEntry, NetworkEntry, Outcome } from "@ai-qa/contracts";

export function redactSensitiveText(text: string, extraSecrets: string[] = []): string {
  let out = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/("password"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/("token"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"');

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

export interface BrowserSignalSnapshot {
  consoleDeltas: ConsoleEntry[];
  networkDeltas: NetworkEntry[];
  dialogs: string[];
  visibleText: string;
  hadNoFeedbackTimeout?: boolean | undefined;
  assertFailedDetail?: string | undefined;
  authExpired?: boolean | undefined;
}

/**
 * 子规格 02 第 8 节：严格区分产品信号、驱动故障与环境异常。
 */
export function classifyBrowserOutcome(snap: BrowserSignalSnapshot): Outcome {
  if (snap.authExpired) {
    return { kind: "env_error", code: "auth_expired", detail: "Session returned HTTP 401" };
  }

  const pageErrors = snap.consoleDeltas.filter((c) => c.level === "pageerror");
  if (pageErrors.length > 0) {
    return {
      kind: "product_signal",
      signal: "uncaught_exception",
      detail: pageErrors[0]!.text
    };
  }

  const serverErrors = snap.networkDeltas.filter((n) => n.status >= 500);
  if (serverErrors.length > 0) {
    const first = serverErrors[0]!;
    return {
      kind: "product_signal",
      signal: "http_5xx",
      detail: `${first.method} ${first.url} -> ${first.status}`
    };
  }

  if (snap.visibleText.trim().length === 0) {
    return {
      kind: "product_signal",
      signal: "blank_page",
      detail: "Page rendered empty visible text after action"
    };
  }

  if (snap.assertFailedDetail) {
    return {
      kind: "product_signal",
      signal: "assert_failed",
      detail: snap.assertFailedDetail
    };
  }

  if (snap.hadNoFeedbackTimeout) {
    return {
      kind: "product_signal",
      signal: "no_feedback_timeout",
      detail: "No UI response within patience threshold while requests remain pending"
    };
  }

  const consoleErrs = snap.consoleDeltas.filter((c) => c.level === "error");
  if (consoleErrs.length > 0) {
    return {
      kind: "product_signal",
      signal: "console_error",
      detail: consoleErrs[0]!.text
    };
  }

  return { kind: "ok" };
}
