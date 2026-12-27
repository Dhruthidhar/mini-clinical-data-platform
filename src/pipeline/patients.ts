import type { DuckDBConnection } from "@duckdb/node-api";
import { count } from "./db";
import { ADDRESS, madeUp, NAME } from "./privacy";
import type { RuleName } from "./rules";
import { ageInYears, asDate, OLDEST_AGE, type Tally } from "./schema";

/** Step 2. Gives every patient row its verdict, and stores the patients we keep. */
export async function judgePatients(db: DuckDBConnection, switchedOff: RuleName[]) {
  // Without the conflict rule, the newest row for a patient would quietly win.
  const order = switchedOff.includes("conflicting_patient") ? "source_row DESC" : "source_row";
  await db.run(`
    CREATE TABLE judged_patients AS
    WITH parsed AS (
      SELECT *, ${asDate('"BIRTHDATE"')} AS birth, ${asDate('"DEATHDATE"')} AS death
      FROM raw_patients
    ), valid AS (
      SELECT *, CASE
        WHEN "Id" IS NULL THEN 'missing_patient'
        WHEN birth IS NULL THEN 'invalid_date'
        WHEN birth > current_date THEN 'future_date' END AS problem
      FROM parsed
    )
    SELECT *, coalesce(problem, CASE
        WHEN row_number() OVER same_person > 1 AND fingerprint = first_value(fingerprint) OVER same_person THEN 'exact_duplicate'
        WHEN row_number() OVER same_person > 1 THEN 'conflicting_patient' END) AS rule
    FROM valid
    WINDOW same_person AS (PARTITION BY "Id", problem IS NULL ORDER BY ${order})`);
}

export async function writePatients(db: DuckDBConnection, shift: string, tally: Tally) {
  await db.run(`
    CREATE TABLE known_patients AS
    SELECT p."Id" AS raw_id, m.made_up AS patient_key, ${shift} AS shift_days, p.birth,
           CASE WHEN p.death >= p.birth THEN p.death END AS death
    FROM judged_patients p JOIN id_map m ON m.kind = 'patient' AND m.raw = p."Id" WHERE p.rule IS NULL`);
  // Only what questions need. A full birth date, race and ethnicity would make almost everyone
  // unique, even without a name.
  await db.run(`
    CREATE TABLE clean.patients AS
    SELECT k.patient_key,
           ${madeUp("name", NAME)} AS name_id, ${madeUp("address", ADDRESS)} AS address_id,
           ${madeUp("ssn", '"SSN"')} AS ssn_id, ${madeUp("drivers", '"DRIVERS"')} AS drivers_id,
           ${madeUp("passport", '"PASSPORT"')} AS passport_id,
           CASE WHEN ${ageInYears("k.birth", "coalesce(k.death, current_date)")} < ${OLDEST_AGE} THEN year(k.birth + k.shift_days) END AS birth_year,
           k.death + k.shift_days AS death_date, p."GENDER" AS sex
    FROM judged_patients p JOIN known_patients k ON k.raw_id = p."Id" WHERE p.rule IS NULL
    ORDER BY k.patient_key`);
  tally("patients", "death_before_birth",
    await count(db, `SELECT count(*) AS n FROM judged_patients WHERE rule IS NULL AND "DEATHDATE" IS NOT NULL AND (death IS NULL OR death < birth)`));
  tally("patients", "shared_ssn",
    await count(db, `SELECT coalesce(sum(c), 0) AS n FROM (SELECT count(*) AS c FROM judged_patients WHERE rule IS NULL AND "SSN" IS NOT NULL GROUP BY "SSN" HAVING c > 1)`));
}
