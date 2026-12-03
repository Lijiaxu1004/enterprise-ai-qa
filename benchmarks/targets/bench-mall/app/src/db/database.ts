import pg from "pg";
import { newDb } from "pg-mem";

export interface QueryablePool {
  query<R extends pg.QueryResultRow = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: R[]; rowCount: number | null }>;
  end(): Promise<void>;
}

export function createMallPool(): QueryablePool {
  const driver = process.env["DB_DRIVER"];
  const connStr = process.env["DATABASE_URL"];

  if (driver === "memory" || !connStr) {
    const mem = newDb();
    const adapter = mem.adapters.createPg();
    const MemPool = adapter.Pool;
    return new MemPool() as unknown as QueryablePool;
  }

  return new pg.Pool({ connectionString: connStr });
}

export async function initMallSchema(pool: QueryablePool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY,
      password TEXT NOT NULL,
      display_name TEXT NOT NULL,
      verified_realname BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      price NUMERIC(10, 2) NOT NULL,
      stock INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS addresses (
      id SERIAL PRIMARY KEY,
      user_email TEXT NOT NULL,
      recipient TEXT NOT NULL,
      phone TEXT NOT NULL,
      full_address TEXT NOT NULL,
      is_default BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS coupons (
      code TEXT PRIMARY KEY,
      discount_amount NUMERIC(10, 2) NOT NULL,
      min_spend NUMERIC(10, 2) NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_email TEXT NOT NULL,
      total_amount NUMERIC(10, 2) NOT NULL,
      paid_amount NUMERIC(10, 2) NOT NULL,
      shipping_address TEXT NOT NULL,
      recipient_phone TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

export async function resetAndSeedMallData(pool: QueryablePool): Promise<void> {
  await initMallSchema(pool);
  await pool.query("DELETE FROM orders;");
  await pool.query("DELETE FROM addresses;");
  await pool.query("DELETE FROM coupons;");
  await pool.query("DELETE FROM products;");
  await pool.query("DELETE FROM users;");

  await pool.query(
    `INSERT INTO users (email, password, display_name, verified_realname) VALUES
      ('buyer@mall.local', 'pass123', '林晓峰', FALSE),
      ('bob@mall.local', 'pass123', '陈博', TRUE);`
  );

  await pool.query(
    `INSERT INTO products (id, title, price, stock) VALUES
      (101, '无线降噪耳机 Air', 100.00, 50),
      (102, '机械键盘 Pro', 399.00, 30),
      (103, '工作站图形显示器 5K', 5699.00, 10);`
  );

  await pool.query(
    `INSERT INTO coupons (code, discount_amount, min_spend) VALUES
      ('SAVE20', 20.00, 99.00),
      ('FULL100', 100.00, 100.00);`
  );

  await pool.query(
    `INSERT INTO addresses (user_email, recipient, phone, full_address, is_default) VALUES
      ('buyer@mall.local', '林晓峰', '13800001111', '上海市浦东新区张江路 100 号（旧址）', TRUE),
      ('buyer@mall.local', '林晓峰', '13800002222', '杭州市西湖区文三路 500 号（新址）', FALSE),
      ('bob@mall.local', '陈博', '13988889999', '北京市海淀区中关村南大街 8 号', TRUE);`
  );

  await pool.query(
    `INSERT INTO orders (user_email, total_amount, paid_amount, shipping_address, recipient_phone, status) VALUES
      ('bob@mall.local', 399.00, 399.00, '北京市海淀区中关村南大街 8 号', '13988889999', 'PAID');`
  );
}

export async function runMallProbe(
  pool: QueryablePool,
  probeName: string,
  userEmail = "buyer@mall.local"
): Promise<number | string> {
  if (probeName === "orders_by_user") {
    const res = await pool.query<{ cnt: string | number }>(
      "SELECT COUNT(*) AS cnt FROM orders WHERE user_email = $1",
      [userEmail]
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }
  if (probeName === "latest_order_address") {
    const res = await pool.query<{ shipping_address: string }>(
      "SELECT shipping_address FROM orders WHERE user_email = $1 ORDER BY id DESC LIMIT 1",
      [userEmail]
    );
    return res.rows[0]?.shipping_address ?? "";
  }
  throw new Error(`Unknown probe: ${probeName}`);
}
