import { handle } from "@/server/http";
import { askPlatform } from "@/server/platform";

const STATUS = { answered: 200, refused: 403, invalid: 400 } as const;

/** The query API: send a plan, get a count or a refusal. */
export async function POST(request: Request) {
  return handle(async () => {
    const answer = await askPlatform(await request.json());
    return Response.json(answer, { status: STATUS[answer.status] });
  });
}
