import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A small made-up hospital in the same layout as the real files. Because we decide who
 * has what, we know the right answer in advance: exactly 25 patients.
 */
export const KNOWN_ANSWER = 25;

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const HEADERS = {
  patients: "Id,BIRTHDATE,DEATHDATE,SSN,DRIVERS,PASSPORT,PREFIX,FIRST,LAST,SUFFIX,MAIDEN,MARITAL,RACE,ETHNICITY,GENDER,BIRTHPLACE,ADDRESS,CITY,STATE,COUNTY,ZIP,LAT,LON,HEALTHCARE_EXPENSES,HEALTHCARE_COVERAGE",
  conditions: "START,STOP,PATIENT,ENCOUNTER,CODE,DESCRIPTION",
  medications: "START,STOP,PATIENT,PAYER,ENCOUNTER,CODE,DESCRIPTION,BASE_COST,PAYER_COVERAGE,DISPENSES,TOTALCOST,REASONCODE,REASONDESCRIPTION",
  observations: "DATE,PATIENT,ENCOUNTER,CODE,DESCRIPTION,VALUE,UNITS,TYPE",
};

export type MadeUpFiles = Record<keyof typeof HEADERS, string[]>;

export const patientRow = (n: number, birth: string) =>
  `${id(n)},${birth},,999-10-${1000 + n},S${10000000 + n},X${10000000 + n}X,Ms.,First${n},Last${n},,,S,white,nonhispanic,${n % 2 ? "F" : "M"},Boston,${n} Example Street,Boston,Massachusetts,Suffolk County,02101,42.1,-71.1,1.00,1.00`;

export const hba1cRow = (n: number, date: string, value: string, unit = "%") =>
  `${date},${id(n)},${id(9000 + n)},4548-4,Hemoglobin A1c/Hemoglobin.total in Blood,${value},${unit},numeric`;

export function madeUpFiles(): MadeUpFiles {
  const files: MadeUpFiles = { patients: [], conditions: [], medications: [], observations: [] };
  for (let n = 1; n <= 75; n++) {
    const child = n >= 41 && n <= 52;
    files.patients.push(patientRow(n, child ? "2000-05-01" : `19${50 + (n % 30)}-05-01`));
    if (n > 52) continue;
    files.conditions.push(`2009-01-05,,${id(n)},${id(9000 + n)},44054006,Diabetes`);
    files.medications.push(`2010-03-10T23:30:00Z,,${id(n)},${id(8000)},${id(9000 + n)},860975,24 HR Metformin hydrochloride 500 MG Extended Release Oral Tablet,1.00,0.00,1,1.00,44054006,Diabetes`);
    if (n <= 25 || child) files.observations.push(hba1cRow(n, "2011-03-10T08:00:00Z", "7.1")); // counts, except the children
    else if (n <= 30) files.observations.push(hba1cRow(n, "2011-03-10T08:00:00Z", "5.7")); // exactly 5.7 is not above 5.7
    else files.observations.push(hba1cRow(n, "2010-03-10T23:59:00Z", "7.1")); // same day as metformin, so not after it
  }
  return files;
}

export function writeFiles(dir: string, files: MadeUpFiles) {
  mkdirSync(dir, { recursive: true });
  for (const name of Object.keys(HEADERS) as (keyof MadeUpFiles)[])
    writeFileSync(join(dir, `${name}.csv`), [HEADERS[name], ...files[name], ""].join("\n"));
}
