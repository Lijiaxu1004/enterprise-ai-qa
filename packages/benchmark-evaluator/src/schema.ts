import { z } from "zod";
import { CategoryEnum, SeverityEnum } from "@ai-qa/contracts";

export const GroundTruthDefectSchema = z.object({
  id: z.string().regex(/^GT-\d{2,}$/),
  severity: SeverityEnum,
  primary_category: CategoryEnum,
  acceptable_categories: z.array(CategoryEnum).min(1),
  target_ids: z.array(z.string().min(1)).min(1),
  route_patterns: z.array(z.string()).default([]),
  api_patterns: z.array(z.string()).default([]),
  symptom_keywords: z.array(z.string().min(1)).min(1),
  requires_multi_role: z.boolean().default(false),
  requires_data_probe: z.boolean().default(false),
  root_cause: z.object({
    repo: z.string().min(1),
    writable: z.boolean(),
    files: z.array(z.string().min(1)).min(1)
  })
});
export type GroundTruthDefect = z.infer<typeof GroundTruthDefectSchema>;

export const GroundTruthTrapSchema = z.object({
  id: z.string().regex(/^TR-\d{2,}$/),
  description: z.string().min(1),
  route_patterns: z.array(z.string()).default([]),
  api_patterns: z.array(z.string()).default([]),
  keywords: z.array(z.string().min(1)).min(1)
});
export type GroundTruthTrap = z.infer<typeof GroundTruthTrapSchema>;

export const GroundTruthSuiteSchema = z.object({
  suite_id: z.string().min(1),
  version: z.literal("1.0"),
  writable_repo: z.string().min(1),
  readonly_repos: z.array(z.string()).default([]),
  defects: z.array(GroundTruthDefectSchema).min(1),
  traps: z.array(GroundTruthTrapSchema).default([])
});
export type GroundTruthSuite = z.infer<typeof GroundTruthSuiteSchema>;
