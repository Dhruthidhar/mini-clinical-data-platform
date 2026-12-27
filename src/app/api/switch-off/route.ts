import { z } from "zod";
import { runSwitchedOff, SWITCHES } from "@/demo/switch-off";
import { handle } from "@/server/http";

const Body = z.object({ rules: z.array(z.enum(SWITCHES.map((s) => s.rule))).max(SWITCHES.length) });

/** Runs the made-up hospital with some cleaning rules off. It never touches the real data. */
export async function POST(request: Request) {
  return handle(async () => {
    const body = Body.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Choose rules from the list." }, { status: 400 });
    return Response.json(await runSwitchedOff(body.data.rules));
  });
}
