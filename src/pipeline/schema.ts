import type { RuleName } from "./rules";

/** The columns each file must have. Any other column, such as race, is only used to spot exact repeats and is never stored. */
export const COLUMNS = {
  patients: ["Id", "BIRTHDATE", "DEATHDATE", "SSN", "DRIVERS", "PASSPORT", "FIRST", "LAST", "MAIDEN", "GENDER", "ADDRESS", "CITY", "STATE", "ZIP"],
  conditions: ["START", "STOP", "PATIENT", "ENCOUNTER", "CODE", "DESCRIPTION"],
  medications: ["START", "STOP", "PATIENT", "ENCOUNTER", "CODE", "DESCRIPTION"],
  observations: ["DATE", "PATIENT", "ENCOUNTER", "CODE", "DESCRIPTION", "VALUE", "UNITS", "TYPE"],
} as const;

export type Table = keyof typeof COLUMNS;
export type EventTable = Exclude<Table, "patients">;
export const TABLES = Object.keys(COLUMNS) as Table[];
export const EVENTS: EventTable[] = ["conditions", "medications", "observations"];

/** Text longer than this is a recording or a note, not a category. */
export const LONG_TEXT = 200;

/** Checks a row against each rule in turn and gives the name of the first one it breaks. */
export const firstBroken = (checks: [RuleName, string][], switchedOff: RuleName[]) => {
  const active = checks.filter(([rule]) => !switchedOff.includes(rule));
  return active.length ? `CASE ${active.map(([rule, test]) => `WHEN ${test} THEN '${rule}'`).join("\n             ")} END` : "NULL";
};

export type Tally = (file: Table, rule: RuleName, rowCount: number) => void;

/** Reads the calendar date as written. A trailing time is ignored, never converted. */
export const asDate = (column: string) =>
  `CASE WHEN regexp_matches(${column}, '^\\d{4}-\\d{2}-\\d{2}([T ].*)?$') THEN TRY_CAST(left(${column}, 10) AS DATE) END`;

/** People of 90 and over are few, so their exact age could point to one person. */
export const OLDEST_AGE = 90;

/** Whole years between two dates, the way people count birthdays. */
export const ageInYears = (birth: string, on: string) =>
  `(date_diff('year', ${birth}, ${on}) - CASE WHEN strftime(${on}, '%m%d') < strftime(${birth}, '%m%d') THEN 1 ELSE 0 END)`;
