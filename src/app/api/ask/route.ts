import { z } from "zod";
import { readWithRules } from "@/query/english";
import type { Answer } from "@/query/engine";
import { sqlFromPlan } from "@/query/sql";
import { handle } from "@/server/http";
import { askPlatform, platform } from "@/server/platform";

const Body = z.object({ question: z.string().trim().min(3).max(500) });

export interface AskReply {
  readBy: "rules" | "sql";
  note: string | null;
  answer: Answer;
  /** The question written as SQL, when it could be turned into a plan. */
  sql: string | null;
  suggestions: string[];
}

/** Plain English in, count out. The reader only writes a plan. The query API's checks decide. */
export async function POST(request: Request) {
  return handle(async () => {
    const body = Body.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Type a question of 3 to 500 characters." }, { status: 400 });
    const engine = await platform();
    const { plan, notUnderstood, suggestions } = readWithRules(body.data.question, engine.catalog);
    const words = notUnderstood.slice(0, 5).map((w) => `"${w.slice(0, 40)}"`).join(", ");
    const note = words ? `Not understood: ${words}. A guess could give a wrong number, so nothing was counted.` : null;
    const answer: Answer = plan
      ? await askPlatform(plan)
      : { status: "invalid", message: "I could not turn that into filters. This system only counts patients by diagnosis, drug, lab value, age and sex." };
    return Response.json({ readBy: "rules", note, suggestions, answer, sql: plan && sqlFromPlan(plan, (type, value) => engine.label(type, value)) } satisfies AskReply);
  });
}
