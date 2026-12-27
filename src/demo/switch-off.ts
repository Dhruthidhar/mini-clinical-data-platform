import type { RuleName } from "../pipeline/rules";
import { RESEARCH_PLAN } from "../research/question";
import { badHospital, withHospital } from "./bad-inputs";
import { KNOWN_ANSWER } from "./made-up-data";

/**
 * Switch off a cleaning rule and see what breaks. The idea comes from mutation testing, where
 * programmers break their own code on purpose to find out whether anything notices.
 */
export const SWITCHES = [
  { rule: "unknown_unit", name: "Reject unknown units", without: "12 mg/dL is read as 12%, so a patient is counted by mistake." },
  { rule: "implausible_value", name: "Reject impossible values", without: "A typing mistake, 71%, is believed." },
  { rule: "future_date", name: "Reject future dates", without: "A test from the year 2999 counts as after metformin." },
  { rule: "conflicting_patient", name: "Reject conflicting patients", without: "The newest birth date wins, so a child is counted as an adult." },
  { rule: "identifier_in_text", name: "Cut names out of notes", without: "A patient's real name reaches the clean store." },
  { rule: "exact_duplicate", name: "Remove repeated rows", without: "A repeat gets in. We count patients, not rows, so this answer survives." },
  { rule: "unknown_patient", name: "Reject unknown patients", without: "A record that belongs to nobody gets in, but there is no patient to count." },
  { rule: "invalid_date", name: "Reject impossible dates", without: "30 February becomes a blank date. A blank is never after metformin, so this answer survives." },
  { rule: "not_a_number", name: "Reject words as numbers", without: '"High" becomes a blank value. A blank is never above 5.7, so this answer survives.' },
] as const satisfies { rule: RuleName; name: string; without: string }[];

export type SwitchRule = (typeof SWITCHES)[number]["rule"];

export interface SwitchOffResult {
  answer: number | null;
  rightAnswer: number;
  /** Rows in the clean store that should not be there. */
  badRowsLetIn: number;
  /** Original names, addresses or ID numbers found in the clean store. */
  identifiersFound: number;
}

export async function runSwitchedOff(rules: SwitchRule[]): Promise<SwitchOffResult> {
  const { files, goodRows } = badHospital();
  return withHospital(files, rules, async ({ report, engine }) => {
    const answer = await engine.ask(RESEARCH_PLAN);
    return {
      answer: answer.status === "answered" ? answer.count : null,
      rightAnswer: KNOWN_ANSWER,
      badRowsLetIn: report.files.reduce((sum, f) => sum + f.kept, 0) - goodRows,
      identifiersFound: report.leakCheck.identifiersFound,
    };
  });
}
