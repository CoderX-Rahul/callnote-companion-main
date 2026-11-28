import http from "node:http";

const port = Number(process.argv[2] ?? 8787);
let first503 = true;
const server = http.createServer((request, response) => {
  const mode =
    new URL(request.url ?? "/", "http://127.0.0.1").pathname.split("/").filter(Boolean)[0] ?? "400";
  const modes = [
    "hang",
    "slow",
    "429",
    "429-no-header",
    "500",
    "400",
    "503",
    "503-once",
    "reset",
    "success",
  ];
  console.log(`Mock AI request mode=${modes.includes(mode) ? mode : "unknown"}`);
  if (mode === "reset") return request.socket.destroy();
  if (mode === "503" || (mode === "503-once" && first503)) {
    if (mode === "503-once") first503 = false;
    return send(response, 503, { error: { message: "Mock service unavailable" } });
  }
  if (mode === "503-once" || mode === "success") return sendSuccess(response);
  request.resume();
  if (mode === "hang") return;
  if (mode === "slow") {
    setTimeout(() => {
      if (!response.destroyed) sendSuccess(response);
    }, 50_000);
    return;
  }
  if (mode === "429" || mode === "429-no-header") {
    if (mode === "429") response.setHeader("Retry-After", "2");
    return send(response, 429, { error: { message: "Mock rate limit" } });
  }
  if (mode === "500") return send(response, 500, { error: { message: "Mock server error" } });
  return send(response, 400, { error: { message: "Mock bad request" } });
});

function sendSuccess(response) {
  const extraction = {
    doctor_mention: null,
    doctor_candidate_ids: [],
    product_mentions: [],
    call_date: null,
    call_time: null,
    purpose: null,
    feedback: null,
    materials_requested: null,
    follow_up_action: null,
    follow_up_due: null,
    clarifying_questions: [],
    competitors: [],
    barriers: [],
    samples: [],
    collateral: [],
    commitments: [],
    hcp_tier: null,
    access_quality: "Unknown",
    pob: [],
  };
  send(response, 200, {
    id: "mock-completion",
    object: "chat.completion",
    created: 0,
    model: "mock-model",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: JSON.stringify(extraction),
        },
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}

function send(response, statusCode, body = { error: { message: "Mock response" } }) {
  response.writeHead(statusCode, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

server.listen(port, "127.0.0.1", () =>
  console.log(`Mock AI server listening on 127.0.0.1:${port}`),
);
