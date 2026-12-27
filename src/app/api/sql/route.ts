import { z } from "zod";
import { handle } from "@/server/http";
import { askPlatform, platform } from "@/server/platform";
import { replyToSql } from "@/server/replies";
import { ONLINE, savedReply } from "@/server/saved";

const Body = z.object({ sql: z.string().trim().min(1).max(4000) });

/** SQL in, count out. The SQL is only read, never run. */
export async function POST(request: Request) {
  return handle(async () => {
    const body = Body.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Write up to 4,000 characters of SQL." }, { status: 400 });
    if (ONLINE) return savedReply("sql", body.data.sql);
    return Response.json(await replyToSql(body.data.sql, await platform(), askPlatform));
  });
}
