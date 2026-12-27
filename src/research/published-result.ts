import type { Step } from "../query/engine";

/** The research answer from the given data, ready to show. Counts only. */
export interface PublishedResult {
  answer: number;
  independent: number | null;
  patients: number | null;
  steps: Step[];
}
