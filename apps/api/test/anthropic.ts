import { CHAT_MODEL } from "../src/ai/chat";

/**
 * A server-sent event stream of one Messages API response, in the documented
 * event order. `usage` sets the prompt and output token counts it reports.
 */
export function sse(
  content: object[],
  stopReason: string,
  usage: { input: number; output: number } = { input: 10, output: 5 },
): Response {
  const events: [string, object][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: `msg_${Math.random()}`,
          type: "message",
          role: "assistant",
          model: CHAT_MODEL,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: usage.input, output_tokens: 0 },
        },
      },
    ],
  ];
  content.forEach((block, index) => {
    const typed = block as { type: string; text?: string; input?: object };
    if (typed.type === "text") {
      events.push([
        "content_block_start",
        { type: "content_block_start", index, content_block: { type: "text", text: "" } },
      ]);
      events.push([
        "content_block_delta",
        { type: "content_block_delta", index, delta: { type: "text_delta", text: typed.text } },
      ]);
    } else {
      events.push([
        "content_block_start",
        { type: "content_block_start", index, content_block: { ...block, input: {} } },
      ]);
      events.push([
        "content_block_delta",
        {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(typed.input) },
        },
      ]);
    }
    events.push(["content_block_stop", { type: "content_block_stop", index }]);
  });
  events.push([
    "message_delta",
    {
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: usage.output },
    },
  ]);
  events.push(["message_stop", { type: "message_stop" }]);
  const body = events
    .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
