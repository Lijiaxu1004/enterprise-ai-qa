import { createHash } from "node:crypto";
import type { Category } from "../schemas/observation-and-finding.js";

const UUID_SEGMENT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID_RE = /^\d+$/;
const LONG_HEX_RE = /^[0-9a-f]{16,}$/i;
const PREFIXED_ID_RE = /^(ord|exp|usr|addr|item|pay|req|tx)_[a-z0-9_-]{4,}$/i;

/**
 * 将动态路径段（如 /orders/1234、/orders/ord_88a1c、UUID）归一化为 :id。
 */
export function normalizeRoutePattern(rawRoute: string): string {
  const withoutOrigin = rawRoute.replace(/^https?:\/\/[^/]+/i, "");
  const pathPart = (withoutOrigin.split("?")[0] ?? "/").trim() || "/";
  const segments = pathPart.split("/").filter(Boolean);

  if (segments.length === 0) return "/";

  const normalized = segments.map((seg) => {
    if (
      NUMERIC_ID_RE.test(seg) ||
      UUID_SEGMENT_RE.test(seg) ||
      LONG_HEX_RE.test(seg) ||
      PREFIXED_ID_RE.test(seg)
    ) {
      return ":id";
    }
    return seg.toLowerCase();
  });

  return "/" + normalized.join("/");
}

export function normalizeApiSignature(rawApi?: string): string {
  if (!rawApi || !rawApi.trim()) return "";
  const parts = rawApi.trim().split(/\s+/);
  if (parts.length === 1) {
    return `ANY ${normalizeRoutePattern(parts[0]!)}`;
  }
  const method = parts[0]!.toUpperCase();
  const route = normalizeRoutePattern(parts.slice(1).join(" "));
  return `${method} ${route}`;
}

const DEFAULT_ANCHOR_SYNONYMS: ReadonlyArray<[RegExp, string]> = [
  [/(立即下单|提交订单|确认下单|去结算|结算按钮|submit\s*order)/i, "submit_order"],
  [/(确认收货地址|保存地址|确认地址)/i, "confirm_address"],
  [/(提交报销|发起报销|重新提交|再次提交)/i, "submit_expense"],
  [/(审批通过|同意报销|确认通过)/i, "approve_expense"],
  [/(驳回|退回修改)/i, "reject_expense"],
  [/(导出报销单|导出数据|导出按钮)/i, "export_records"]
];

/**
 * 归一化元素语义锚点，支持叠加项目级缓存词表。
 */
export function normalizeElementAnchor(
  anchor?: string,
  projectVocabulary?: Readonly<Record<string, string>>
): string {
  if (!anchor || !anchor.trim()) return "";
  const trimmed = anchor
    .trim()
    .toLowerCase()
    .replace(/(按钮|图标|输入框|链接|弹窗|button|icon|input)$/i, "")
    .replace(/\s+/g, " ")
    .trim();

  if (projectVocabulary && projectVocabulary[trimmed]) {
    return projectVocabulary[trimmed]!;
  }

  for (const [pattern, canonical] of DEFAULT_ANCHOR_SYNONYMS) {
    if (pattern.test(anchor)) {
      return canonical;
    }
  }

  return trimmed;
}

export interface FingerprintInput {
  targetId: string;
  route: string;
  elementAnchor?: string | undefined;
  api?: string | undefined;
  category: Category;
  projectVocabulary?: Readonly<Record<string, string>> | undefined;
}

/**
 * 子规格 01 第 7 节：计算跨人格、跨轮次稳定的缺陷指纹 fp_<12hex>。
 */
export function computeFingerprint(input: FingerprintInput): string {
  const canonicalPayload = [
    input.targetId.trim().toLowerCase(),
    normalizeRoutePattern(input.route),
    normalizeElementAnchor(input.elementAnchor, input.projectVocabulary),
    normalizeApiSignature(input.api),
    input.category
  ].join("|");

  const digest = createHash("sha256")
    .update(canonicalPayload, "utf8")
    .digest("hex")
    .slice(0, 12);

  return `fp_${digest}`;
}
