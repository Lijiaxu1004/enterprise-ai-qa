import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/**/tests/**/*.test.ts",
      "benchmarks/targets/bench-oa/tests/**/*.test.ts",
      "tests/**/*.test.ts"
    ],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 30000
  }
});
