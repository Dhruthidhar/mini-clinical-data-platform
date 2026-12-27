/** Turns unexpected errors into a plain message. Details stay in the server log. */
export async function handle(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ error: "The request is not valid JSON." }, { status: 400 });
    console.error(error);
    const known = error instanceof Error && error.message.startsWith("No clinical store yet");
    return Response.json({ error: known ? (error as Error).message : "Something went wrong on the server." }, { status: known ? 503 : 500 });
  }
}
