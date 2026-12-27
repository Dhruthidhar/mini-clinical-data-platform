import { z } from "zod";
import { readQuestion } from "@/ai/read-question";
import type { Answer } from "@/query/engine";
import { handle } from "@/server/http";
import { askPlatform, platform } from "@/server/platform";

const Body = z.object({ question: z.string().trim().min(3).max(500) });

export interface AskReply {
  readBy: "claude" | "rules";
  note: string | null;
  answer: Answer;
}

/** Plain English in, count out. The reader only writes a plan. The query API's checks decide. */
export async function POST(request: Request) {
  return handle(async () => {
    const body = Body.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Type a question of 3 to 500 characters." }, { status: 400 });
    const { plan, readBy, note } = await readQuestion(body.data.question, (await platform()).catalog);
    const answer: Answer = plan
      ? await askPlatform(plan)
      : { status: "invalid", message: "I could not turn that into filters. This system only counts patients by diagnosis, drug, lab value, age and sex." };
    return Response.json({ readBy, note, answer } satisfies AskReply);
  });
}
