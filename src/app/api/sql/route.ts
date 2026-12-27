import { z } from "zod";
import type { AskReply } from "@/app/api/ask/route";
import { planFromSql, SqlProblem, sqlFromPlan } from "@/query/sql";
import { handle } from "@/server/http";
import { askPlatform, platform } from "@/server/platform";

const Body = z.object({ sql: z.string().trim().min(1).max(4000) });

/** SQL in, count out. The SQL is only read, never run, and then checked like any other question. */
export async function POST(request: Request) {
  return handle(async () => {
    const body = Body.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Write up to 4,000 characters of SQL." }, { status: 400 });
    const engine = await platform();
    const reply = (rest: Pick<AskReply, "answer" | "sql">) => Response.json({ readBy: "sql", note: null, suggestions: [], ...rest } satisfies AskReply);
    try {
      const plan = await planFromSql(body.data.sql, engine.catalog);
      return reply({ answer: await askPlatform(plan), sql: sqlFromPlan(plan, (type, value) => engine.label(type, value)) });
    } catch (error) {
      if (error instanceof SqlProblem) return reply({ answer: { status: "invalid", message: error.message }, sql: null });
      throw error;
    }
  });
}
