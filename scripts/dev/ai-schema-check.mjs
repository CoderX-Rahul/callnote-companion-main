import { createServer } from "vite";

// Use the application's TypeScript module without starting an HTTP listener.
process.env.AI_TIMING_LOGS = "false";
globalThis.AI_SDK_LOG_WARNINGS = false;
let vite;
try {
  vite = await createServer({
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, ws: false, watch: null },
  });
  const { createExtractionAttempt, extractionSchema, resolveAiConfig, resolveAiFallback } =
    await vite.ssrLoadModule("/src/lib/ai.server.ts");
  const primary = resolveAiConfig(process.env);
  const fallback = resolveAiFallback(process.env, primary);
  for (const [label, config] of [
    ["primary", primary],
    ["fallback", fallback],
  ]) {
    if (!config) continue;
    const start = performance.now();
    let passed = false;
    try {
      const endpoint = new URL(config.baseURL);
      if (config.headers || /(?:^|\.)lovable\.dev$/i.test(endpoint.hostname)) throw new Error();
      const attempt = createExtractionAttempt(
        config,
        "Extract the structured call report. Use empty arrays and null for unstated values as allowed by the schema.",
        "Fictional example: Dr. Example asked for a brochure after a routine visit.",
      );
      const result = await attempt(AbortSignal.timeout(config.limits.timeoutMs), 1);
      passed = extractionSchema.safeParse(result.extraction).success;
    } catch {
      // Provider errors may include request or response data.
    }
    console.log(`${label} ${passed ? "PASS" : "FAIL"} ${Math.round(performance.now() - start)} ms`);
    if (!passed) process.exitCode = 1;
  }
} catch {
  console.error("Schema check setup failed.");
  process.exitCode = 1;
} finally {
  await vite?.close();
}
