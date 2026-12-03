import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zodToJsonSchema } from "zod-to-json-schema";
import { AiQaConfigSchema } from "../schemas/ai-qa-config.js";
import { PersonaSchema } from "../schemas/persona.js";
import {
  FindingSchema,
  RawObservationSchema
} from "../schemas/observation-and-finding.js";
import {
  FixResultSchema,
  FixTicketPayloadSchema
} from "../schemas/fixer-projection.js";
import { RunStateSchema } from "../schemas/run-state.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(currentDir, "../../json-schemas");

export function exportAllJsonSchemas(targetDir = outDir): string[] {
  mkdirSync(targetDir, { recursive: true });

  const exportsMap: Array<[string, Parameters<typeof zodToJsonSchema>[0]]> = [
    ["ai-qa-config.schema.json", AiQaConfigSchema],
    ["persona.schema.json", PersonaSchema],
    ["raw-observation.schema.json", RawObservationSchema],
    ["finding.schema.json", FindingSchema],
    ["qa-feedback.schema.json", FixTicketPayloadSchema],
    ["fix-result.schema.json", FixResultSchema],
    ["run-state.schema.json", RunStateSchema]
  ];

  const written: string[] = [];
  for (const [filename, schema] of exportsMap) {
    const jsonSchema = zodToJsonSchema(schema, {
      name: filename.replace(".schema.json", ""),
      $refStrategy: "none"
    });
    const fullPath = resolve(targetDir, filename);
    writeFileSync(fullPath, JSON.stringify(jsonSchema, null, 2) + "\n", "utf8");
    written.push(fullPath);
  }
  return written;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = exportAllJsonSchemas();
  console.log(`Exported ${files.length} JSON schemas to ${outDir}`);
}
