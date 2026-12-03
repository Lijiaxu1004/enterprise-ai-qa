import { z } from "zod";

export const PerturbationSchema = z.object({
  network: z.enum(["fast", "4g", "slow_3g", "offline_flap"]).optional(),
  cpuSlowdown: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(6)]).optional(),
  device: z.string().optional(),
  locale: z.string().optional(),
  timezone: z.string().optional(),
  colorScheme: z.enum(["light", "dark"]).optional()
});
export type Perturbation = z.infer<typeof PerturbationSchema>;

export const CriticWeightsSchema = z
  .object({
    functional: z.number().min(0).max(1),
    usability: z.number().min(0).max(1),
    data_integrity: z.number().min(0).max(1),
    compliance: z.number().min(0).max(1)
  })
  .refine(
    (w) =>
      Math.abs(w.functional + w.usability + w.data_integrity + w.compliance - 1.0) < 1e-6,
    { message: "critic_weights must sum to 1.0" }
  );
export type CriticWeights = z.infer<typeof CriticWeightsSchema>;

export const PersonaSchema = z.object({
  schema_version: z.literal("1.0"),
  id: z.string().regex(/^[a-z0-9-]+$/),
  version: z.number().int().positive(),
  display_name: z.string().min(1),
  profile: z.object({
    background: z.string().min(1),
    tech_literacy: z.enum(["low", "medium", "high"]),
    domain_knowledge: z.enum(["none", "basic", "expert"])
  }),
  behavior: z.object({
    patience_sec: z.number().positive(),
    reading_depth: z.enum(["skim", "normal", "thorough"]),
    input_style: z.enum(["careful", "normal", "sloppy"]),
    error_recovery: z.enum(["persistent", "normal", "give_up_fast"]),
    preferred_targets: z.array(z.string().min(1)).min(1),
    default_perturbation: PerturbationSchema.optional()
  }),
  focus: z.array(z.string().min(1)).min(1),
  critic_weights: CriticWeightsSchema,
  model_tier: z.object({
    act: z.enum(["fast", "reasoning"]),
    critique: z.enum(["fast", "reasoning"])
  }),
  budget: z.object({
    max_steps: z.number().int().min(5).max(300),
    max_minutes: z.number().positive().max(60)
  })
});

export type Persona = z.infer<typeof PersonaSchema>;
