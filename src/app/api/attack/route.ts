import { runAttack, type AttackMove, type AttackResult } from "@/attack/attack";
import { handle } from "@/server/http";
import { platform } from "@/server/platform";
import { ONLINE, SAVED } from "@/server/saved";

export type AttackEvent = { type: "move"; move: AttackMove } | { type: "result"; result: AttackResult } | { type: "error"; message: string };

/** Streams the attack one line of JSON at a time, so the page can show each move as it happens. */
export async function POST() {
  return handle(async () => {
    if (ONLINE) {
      const events: AttackEvent[] = [...SAVED.attack.moves.map((move) => ({ type: "move" as const, move })), { type: "result", result: SAVED.attack.result }];
      return new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(""), { headers: { "Content-Type": "application/x-ndjson" } });
    }
    const engine = await platform();
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: AttackEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        try {
          send({ type: "result", result: await runAttack(engine, (move) => send({ type: "move", move })) });
        } catch (error) {
          console.error(error);
          send({ type: "error", message: "The attack stopped early because of a problem on the server." });
        }
        controller.close();
      },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
  });
}
