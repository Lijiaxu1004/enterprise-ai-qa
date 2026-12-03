import {
  createMallPool,
  resetAndSeedMallData,
  runMallProbe
} from "./database.js";

async function main() {
  const action = process.argv[2];
  const pool = createMallPool();
  try {
    if (action === "seed" || action === "reset") {
      await resetAndSeedMallData(pool);
      console.log(`Mall database ${action} completed.`);
    } else if (action === "probe") {
      const probeName = process.argv[3] ?? "";
      const arg = process.argv[4] ?? "buyer@mall.local";
      const val = await runMallProbe(pool, probeName, arg);
      process.stdout.write(String(val));
    } else {
      throw new Error(`Unsupported db cli command: ${String(action)}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
