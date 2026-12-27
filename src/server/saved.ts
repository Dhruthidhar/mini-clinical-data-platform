import type { AskReply } from "@/app/api/ask/route";
import type { AttackMove, AttackResult } from "@/attack/attack";
import type { PipelineReport } from "@/pipeline/run";
import type { Answer } from "@/query/engine";
import type { PublishedResult } from "@/research/published-result";
import file from "../../results/given-data.json";

/** Everything the first page needs. */
export interface Overview {
  report: PipelineReport;
  answer: Answer;
  patients: number | null;
  /** The research question written as SQL. */
  sql: string;
  /** The second program's count. */
  independent: number | null;
  /** True only for `npm run demo`, where every patient is made up. */
  madeUp: boolean;
}

/** Released counts from the given data, written by `npm run save-answers`. It holds no patient data. */
export interface SavedAnswers {
  overview: Overview;
  questions: { text: string; reply: AskReply }[];
  sql: { text: string; reply: AskReply }[];
  attack: { moves: AttackMove[]; result: AttackResult };
}

/** True on the public website. The given data may not be uploaded, so that site only shows saved counts. Vercel sets this variable. */
export const ONLINE = Boolean(process.env.VERCEL);
export const SAVED = file as unknown as SavedAnswers;

/** The saved research answer, for showing beside the made-up patients of `npm run demo`. */
export function savedResult(): PublishedResult | null {
  const { answer, independent, patients } = SAVED.overview;
  return answer.status === "answered" ? { answer: answer.count, steps: answer.steps, independent, patients } : null;
}

const NOT_SAVED = "This site only has saved counts, because the data may not be uploaded. Pick a question from the list, or run the project on your computer to ask your own.";

export function savedReply(kind: "questions" | "sql", text: string): Response {
  const found = SAVED[kind].find((item) => item.text.trim() === text.trim());
  return found ? Response.json(found.reply) : Response.json({ error: NOT_SAVED }, { status: 404 });
}
