import type { AskReply } from "@/app/api/ask/route";
import type { Answer, QueryEngine } from "../query/engine";
import { readWithRules } from "../query/english";
import { planFromSql, SqlProblem, sqlFromPlan } from "../query/sql";

type Ask = (plan: unknown) => Promise<Answer>;

/** Plain English in, count out. The reader only writes a plan. The query API's checks decide. */
export async function replyToQuestion(question: string, engine: QueryEngine, ask: Ask): Promise<AskReply> {
  const { plan, notUnderstood, suggestions } = readWithRules(question, engine.catalog);
  const words = notUnderstood.slice(0, 5).map((w) => `"${w.slice(0, 40)}"`).join(", ");
  const note = words ? `Not understood: ${words}. A guess could give a wrong number, so nothing was counted.` : null;
  const answer: Answer = plan
    ? await ask(plan)
    : { status: "invalid", message: "I could not turn that into filters. This system only counts patients by diagnosis, drug, lab value, age and sex." };
  return { readBy: "rules", note, suggestions, answer, sql: plan && sqlFromPlan(plan, (type, value) => engine.label(type, value)) };
}

/** SQL in, count out. The SQL is only read, never run, and then checked like any other question. */
export async function replyToSql(sql: string, engine: QueryEngine, ask: Ask): Promise<AskReply> {
  const reply = (answer: Answer, asSql: string | null): AskReply => ({ readBy: "sql", note: null, suggestions: [], answer, sql: asSql });
  try {
    const plan = await planFromSql(sql, engine.catalog);
    return reply(await ask(plan), sqlFromPlan(plan, (type, value) => engine.label(type, value)));
  } catch (error) {
    if (error instanceof SqlProblem) return reply({ status: "invalid", message: error.message }, null);
    throw error;
  }
}
