import type { DuckDBConnection } from "@duckdb/node-api";
import { count, rows } from "./db";
import type { IdKind, Pseudonymizer } from "./pseudonyms";
import { EVENTS, LONG_TEXT, type Tally } from "./schema";

/** Step 3. Made-up IDs, names cut out of free text, and a final search for anything left. */
export const NAME = `nullif(concat_ws(' ', "FIRST", "LAST", "MAIDEN"), '')`;
export const ADDRESS = `nullif(concat_ws(', ', "ADDRESS", "CITY", "STATE", "ZIP"), '')`;

export async function buildIdMaps(db: DuckDBConnection, pseudonymizer: Pseudonymizer) {
  const sources: Record<IdKind, string> = {
    patient: `SELECT "Id" AS v FROM judged_patients WHERE rule IS NULL`,
    encounter: EVENTS.map((t) => `SELECT "ENCOUNTER" AS v FROM raw_${t}`).join(" UNION "),
    name: `SELECT ${NAME} AS v FROM raw_patients`,
    address: `SELECT ${ADDRESS} AS v FROM raw_patients`,
    ssn: `SELECT "SSN" AS v FROM raw_patients`,
    drivers: `SELECT "DRIVERS" AS v FROM raw_patients`,
    passport: `SELECT "PASSPORT" AS v FROM raw_patients`,
  };
  await db.run(`CREATE TABLE id_map (kind VARCHAR, raw VARCHAR, made_up VARCHAR, shift_days INTEGER)`);
  const appender = await db.createAppender("id_map");
  for (const kind of Object.keys(sources) as IdKind[]) {
    const values = await rows<{ v: string }>(db, `SELECT DISTINCT v FROM (${sources[kind]}) WHERE v IS NOT NULL`);
    for (const { v } of values) {
      appender.appendVarchar(kind);
      appender.appendVarchar(v);
      appender.appendVarchar(pseudonymizer.id(kind, v));
      appender.appendInteger(kind === "patient" ? pseudonymizer.shiftDays(v) : 0);
      appender.endRow();
    }
  }
  appender.closeSync();
}

export const madeUp = (kind: IdKind, column: string) =>
  `(SELECT made_up FROM id_map WHERE kind = '${kind}' AND raw = ${column})`;

/** Cuts the patient's own name, address and ID numbers out of free text. The row itself is kept. */
export async function removeIdentifiersFromText(db: DuckDBConnection, tally: Tally) {
  await db.run(`
    CREATE TABLE own_identifiers AS
    SELECT "Id" AS id, list_filter([lower("LAST"), lower("MAIDEN"), lower("ADDRESS"), lower("SSN"), lower("DRIVERS"), lower("PASSPORT"), lower("Id")], lambda x: length(x) >= 3) AS telling,
           list_filter(["FIRST", "LAST", "MAIDEN", "ADDRESS", "SSN", "DRIVERS", "PASSPORT", "Id"], lambda x: length(x) >= 2) AS every_one
    FROM judged_patients WHERE rule IS NULL`);
  for (const table of EVENTS) {
    const columns = table === "observations" ? ['"DESCRIPTION"', '"VALUE"'] : ['"DESCRIPTION"'];
    const whole = (list: string) => `'(?i)(^|[^\\pL\\pN])(' || array_to_string(list_transform(${list}, lambda x: regexp_escape(x)), '|') || ')($|[^\\pL\\pN])'`;
    let changed = 0;
    for (const column of columns) {
      // The quick test finds candidates. The slower one insists on whole words.
      const hit = `list_bool_or(list_transform(telling, lambda x: contains(lower(${column}), x))) AND regexp_matches(${column}, ${whole("telling")})`;
      const where = `FROM own_identifiers WHERE id = "PATIENT" AND length(${column}) <= ${LONG_TEXT} AND ${column} LIKE '% %' AND ${hit}`;
      changed += await count(db, `SELECT count(*) AS n FROM raw_${table} t WHERE EXISTS (SELECT 1 ${where})`);
      // Twice, because "First Last" share the space between them and one pass sees only the first.
      const cutOnce = (text: string) => `regexp_replace(${text}, ${whole("every_one")}, '\\1[removed]\\3', 'g')`;
      const cut = cutOnce(cutOnce(column));
      await db.run(`UPDATE raw_${table} SET ${column} = ${cut} ${where}`);
    }
    tally(table, "identifier_in_text", changed);
  }
}

export interface LeakCheck {
  valuesChecked: number;
  identifiersFound: number;
}

/** Searches every text value in the finished store for any original identifier. */
export async function checkForLeaks(db: DuckDBConnection): Promise<LeakCheck> {
  const columns = await rows<{ t: string; c: string }>(db,
    `SELECT table_name AS t, column_name AS c FROM duckdb_columns() WHERE database_name = 'clean' AND data_type = 'VARCHAR'`);
  await db.run(`CREATE TABLE output_values AS ${columns.map(({ t, c }) => `SELECT DISTINCT "${c}" AS v FROM clean."${t}"`).join(" UNION ")}`);
  await db.run(`
    CREATE TABLE raw_identifiers AS
    SELECT raw AS v FROM id_map UNION SELECT "ADDRESS" FROM raw_patients
    UNION SELECT concat_ws(' ', "FIRST", "LAST") FROM raw_patients UNION SELECT "Id" FROM raw_patients`);
  return {
    valuesChecked: await count(db, `SELECT count(*) AS n FROM output_values WHERE v IS NOT NULL`),
    identifiersFound: await count(db, `
      SELECT count(*) AS n FROM output_values WHERE v IN (SELECT v FROM raw_identifiers WHERE v IS NOT NULL)
        OR regexp_matches(v, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}') OR regexp_matches(v, '\\b\\d{3}-\\d{2}-\\d{4}\\b')
        OR (v LIKE '% %' AND EXISTS (SELECT 1 FROM raw_identifiers i WHERE i.v LIKE '% %' AND contains(lower(output_values.v), lower(i.v))))`),
  };
}
