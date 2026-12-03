import pg from "pg";
import { newDb } from "pg-mem";

export interface OaQueryablePool {
  query<R extends pg.QueryResultRow = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: R[]; rowCount: number | null }>;
  end(): Promise<void>;
}

export function createOaPool(): OaQueryablePool {
  const driver = process.env["DB_DRIVER"];
  const connStr = process.env["DATABASE_URL"];

  if (driver === "memory" || !connStr) {
    const mem = newDb();
    const adapter = mem.adapters.createPg();
    const MemPool = adapter.Pool;
    return new MemPool() as unknown as OaQueryablePool;
  }

  return new pg.Pool({ connectionString: connStr });
}

export async function initOaSchema(pool: OaQueryablePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS staff (
      email TEXT PRIMARY KEY,
      password TEXT NOT NULL,
      display_name TEXT NOT NULL,
      department TEXT NOT NULL,
      role TEXT NOT NULL,
      phone TEXT NOT NULL,
      salary_band TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id SERIAL PRIMARY KEY,
      applicant_email TEXT NOT NULL,
      title TEXT NOT NULL,
      reason TEXT NOT NULL,
      items_json TEXT NOT NULL,
      total_amount NUMERIC(10, 2) NOT NULL,
      status TEXT NOT NULL,
      reject_comment TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

export async function resetAndSeedOaData(pool: OaQueryablePool): Promise<void> {
  await initOaSchema(pool);
  await pool.query("DELETE FROM expenses;");
  await pool.query("DELETE FROM staff;");

  await pool.query(`
    INSERT INTO staff (email, password, display_name, department, role, phone, salary_band) VALUES
      ('emp@oa.local', 'pass123', '周敏', '华东交付部', 'employee', '13600001001', 'P5-18000'),
      ('mgr@oa.local', 'pass123', '赵主管', '华东交付部', 'manager', '13712348888', 'M2-46000'),
      ('fin@oa.local', 'pass123', '孙会计', '集团财务部', 'finance', '13599990000', 'P7-35000');
  `);

  await pool.query(`
    INSERT INTO expenses (applicant_email, title, reason, items_json, total_amount, status, reject_comment) VALUES
      ('emp@oa.local', '11月市内交通补贴草稿', '客户拜访打车费用', '[120, 80]', 200.00, 'DRAFT', NULL),
      ('emp@oa.local', '历史已结清差旅报销单', '上月深圳出差住宿费', '[880]', 880.00, 'PAID', NULL);
  `);
}

export async function runOaProbe(
  pool: OaQueryablePool,
  probeName: string,
  applicantEmail = "emp@oa.local"
): Promise<string> {
  if (probeName === "latest_expense_status") {
    const res = await pool.query<{ status: string }>(
      "SELECT status FROM expenses WHERE applicant_email = $1 ORDER BY id DESC LIMIT 1",
      [applicantEmail]
    );
    return res.rows[0]?.status ?? "";
  }
  throw new Error(`Unknown OA probe: ${probeName}`);
}
