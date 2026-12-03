import { createOaPool, resetAndSeedOaData, runOaProbe } from "./database.js";

async function main() {
  const action = process.argv[2];
  const pool = createOaPool();
  try {
    if (action === "seed" || action === "reset") {
      await resetAndSeedOaData(pool);
      console.log(`OA database ${action} completed.`);
    } else if (action === "probe") {
      const probeName = process.argv[3] ?? "";
      const email = process.argv[4] ?? "emp@oa.local";
      const val = await runOaProbe(pool, probeName, email);
      process.stdout.write(String(val));
    } else {
      throw new Error(`Unsupported OA db cli command: ${String(action)}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
