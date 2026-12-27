import type { DuckDBConnection } from "@duckdb/node-api";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { count, rows, text } from "./db";
import { COLUMNS, type Table, type Tally } from "./schema";

/** Step 1. Loads one file into memory as text. Nothing is judged or changed yet. */
export async function loadRawFile(db: DuckDBConnection, dataDir: string, table: Table, tally: Tally) {
  const path = join(dataDir, `${table}.csv`);
  if (!existsSync(path)) throw new Error(`Missing file: ${table}.csv was not found in ${dataDir}`);
  const source = `read_csv(${text(path)}, header = true, all_varchar = true, delim = ',', quote = '"', escape = '"',
    store_rejects = true, rejects_table = 'malformed_${table}', rejects_scan = 'scan_${table}')`;

  const unreadable = (error: unknown) =>
    new Error(`${table}.csv could not be read as a comma-separated file. Look for a quote that is never closed.`, { cause: error });

  const found = (await rows<{ column_name: string }>(db, `DESCRIBE SELECT * FROM ${source}`).catch((error) => { throw unreadable(error); })).map((r) => r.column_name);
  const missing = COLUMNS[table].filter((c) => !found.includes(c));
  if (missing.length) throw new Error(`${table}.csv is missing these columns: ${missing.join(", ")}`);

  // Blank and whitespace-only fields become NULL, so later rules see one kind of "empty".
  const cleaned = COLUMNS[table].map((c) => `nullif(trim("${c}"), '') AS "${c}"`).join(", ");
  // The fingerprint covers every column in the file, including ones we do not keep. Two
  // prescriptions that differ only in cost are different rows, not duplicates.
  const everything = found.map((c) => `coalesce(trim("${c.replaceAll('"', '""')}"), chr(0))`).join(", ");
  await db.run(`CREATE TABLE raw_${table} AS
    SELECT row_number() OVER () AS source_row, md5(concat_ws(chr(1), ${everything})) AS fingerprint, ${cleaned} FROM ${source}`).catch((error) => { throw unreadable(error); });

  // An unclosed quote swallows every line after it, so going on would lose rows without a trace.
  const [open] = await rows<{ line: bigint }>(db, `SELECT line FROM malformed_${table} WHERE error_message ILIKE '%unterminated quote%' ORDER BY line LIMIT 1`);
  if (open) throw new Error(`${table}.csv could not be read past line ${open.line}: a quote is opened there and never closed.`);

  await db.run(`INSERT INTO rejected SELECT DISTINCT '${table}', line, 'malformed_row' FROM malformed_${table}`);
  tally(table, "malformed_row", await count(db, `SELECT count(DISTINCT line) AS n FROM malformed_${table}`));
}
