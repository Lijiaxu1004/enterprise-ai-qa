import { z } from "zod";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { CategoryEnum } from "../schemas/observation-and-finding.js";

export const GuardrailRuleYamlSchema = z.object({
  id: z.string().regex(/^GR-\d{3,}$/),
  type: z.enum([
    "design_intent",
    "false_positive",
    "regression_lock",
    "business_rule"
  ]),
  applies_to: z.object({
    route: z.string().nullable().default(null),
    category: z.array(CategoryEnum).default([]),
    fingerprint: z.string().nullable().default(null)
  }),
  effect: z.enum(["suppress", "downgrade", "enforce"]),
  source: z.string().min(1)
});
export type GuardrailRuleYaml = z.infer<typeof GuardrailRuleYamlSchema>;

export interface GuardrailEntry {
  heading: string;
  rule: GuardrailRuleYaml;
  notes: string;
}

const SECTION_REGEX = /^##\s+(.+)$/gm;
const YAML_BLOCK_REGEX = /```ya?ml\r?\n([\s\S]*?)```/;

/**
 * 解析 .ai-qa/guardrails.md 中的结构化规则与说明。
 */
export function parseGuardrailsMarkdown(markdown: string): GuardrailEntry[] {
  const entries: GuardrailEntry[] = [];
  const matches = [...markdown.matchAll(SECTION_REGEX)];

  for (let i = 0; i < matches.length; i++) {
    const current = matches[i]!;
    const heading = (current[1] ?? "").trim();
    const startIdx = (current.index ?? 0) + current[0].length;
    const endIdx = i + 1 < matches.length ? (matches[i + 1]!.index ?? markdown.length) : markdown.length;
    const body = markdown.slice(startIdx, endIdx).trim();

    const yamlMatch = body.match(YAML_BLOCK_REGEX);
    if (!yamlMatch || !yamlMatch[1]) continue;

    const parsedYaml = parseYaml(yamlMatch[1]);
    const rule = GuardrailRuleYamlSchema.parse(parsedYaml);
    const notes = body.replace(YAML_BLOCK_REGEX, "").trim();

    entries.push({ heading, rule, notes });
  }

  return entries;
}

/**
 * 将新规则追加序列化到 guardrails.md 末尾（供 /ai-qa ignore 或回归锁自动追加）。
 */
export function appendGuardrailToMarkdown(
  existingMarkdown: string,
  entry: Omit<GuardrailEntry, "rule"> & { rule: Omit<GuardrailRuleYaml, "id"> & { id?: string } }
): string {
  const existing = existingMarkdown.trim()
    ? parseGuardrailsMarkdown(existingMarkdown)
    : [];

  let nextNum = 1;
  for (const item of existing) {
    const num = Number.parseInt(item.rule.id.replace("GR-", ""), 10);
    if (!Number.isNaN(num) && num >= nextNum) {
      nextNum = num + 1;
    }
  }

  const assignedId = entry.rule.id ?? `GR-${String(nextNum).padStart(3, "0")}`;
  const validatedRule = GuardrailRuleYamlSchema.parse({
    ...entry.rule,
    id: assignedId
  });

  const base = existingMarkdown.trim()
    ? existingMarkdown.trimEnd() + "\n\n"
    : "# AI QA Guardrails\n\n";

  const yamlText = stringifyYaml(validatedRule).trimEnd();
  const headingLine = entry.heading.startsWith(assignedId)
    ? `## ${entry.heading}`
    : `## ${assignedId} ${entry.heading}`;

  return `${base}${headingLine}\n\n\`\`\`yaml\n${yamlText}\n\`\`\`\n\n${entry.notes.trim()}\n`;
}
