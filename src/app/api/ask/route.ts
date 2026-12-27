import { z } from "zod";
import type { Answer } from "@/query/engine";
import { handle } from "@/server/http";
import { askPlatform, platform } from "@/server/platform";
import { replyToQuestion } from "@/server/replies";
import { ONLINE, savedReply } from "@/server/saved";

const Body = z.object({ question: z.string().trim().min(3).max(500) });

export interface AskReply {
  readBy: "rules" | "sql";
  note: string | null;
  answer: Answer;
  /** The question written as SQL, when it could be turned into a plan. */
  sql: string | null;
  suggestions: string[];
}

/** Plain English in, count out. */
export async function POST(request: Request) {
  return handle(async () => {
    const body = Body.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Type a question of 3 to 500 characters." }, { status: 400 });
    if (ONLINE) return savedReply("questions", body.data.question);
    return Response.json(await replyToQuestion(body.data.question, await platform(), askPlatform));
  });
}
