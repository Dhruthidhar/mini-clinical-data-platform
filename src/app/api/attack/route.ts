import { z } from "zod";
import { runAttack, type AttackMove, type AttackResult } from "@/ai/attack";
import { claudeAvailable } from "@/ai/claude";
import { handle } from "@/server/http";
import { platform } from "@/server/platform";

const Body = z.object({ attacker: z.enum(["script", "claude"]) });

export type AttackEvent = { type: "move"; move: AttackMove } | { type: "result"; result: AttackResult } | { type: "error"; message: string };

/** Streams the attack one line of JSON at a time, so the page can show each move as it happens. */
export async function POST(request: Request) {
  return handle(async () => {
    const body = Body.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Choose script or claude as the attacker." }, { status: 400 });
    if (body.data.attacker === "claude" && !claudeAvailable()) return Response.json({ error: "Claude is not set up. The scripted attack needs no key." }, { status: 400 });
    const engine = await platform();

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: AttackEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        try {
          send({ type: "result", result: await runAttack(engine, body.data.attacker, (move) => send({ type: "move", move })) });
        } catch (error) {
          console.error(error);
          send({ type: "error", message: "The attack stopped early because the attacker had a problem." });
        }
        controller.close();
      },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
  });
}
