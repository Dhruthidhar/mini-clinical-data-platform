import type { Step } from "../query/engine";

/** The answer from the real files, saved by `npm run publish-result`. Counts only. */
export interface PublishedResult {
  answer: number;
  independent: number | null;
  patients: number;
  records: number;
  steps: Step[];
}
