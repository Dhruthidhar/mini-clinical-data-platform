import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";

export type Row = Record<string, unknown>;

export async function openDatabase(path = ":memory:", readOnly = false): Promise<DuckDBConnection> {
  const instance = await DuckDBInstance.create(path, readOnly ? { access_mode: "READ_ONLY" } : {});
  return instance.connect();
}

export async function rows<T = Row>(db: DuckDBConnection, sql: string, params?: (string | number)[]): Promise<T[]> {
  const result = await db.runAndReadAll(sql, params);
  return result.getRowObjects() as T[];
}

export async function count(db: DuckDBConnection, sql: string): Promise<number> {
  const [row] = await rows<{ n: bigint | number }>(db, sql);
  return Number(row.n);
}

/** Quotes a value we control (a path or rule constant) for use inside SQL text. */
export function text(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
