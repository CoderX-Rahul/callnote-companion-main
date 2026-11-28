import { describe, expect, it, vi } from "vitest";
import {
  AI_DEFAULT_LIMITS,
  AI_SDK_MAX_RETRIES,
  classifyAiError,
  buildAiProviderOptions,
  createAiCircuitBreaker,
  resolveAiFallback,
  withAiFailover,
  normalizeGeminiRequestBody,
  prefilterMaster,
  resolveAiConfig,
  resolveAiLimits,
  withAiRetry,
} from "@/lib/ai.server";

describe("resolveAiConfig", () => {
  it("preserves the current Lovable gateway configuration when no override key is set", () => {
    expect(resolveAiConfig({ LOVABLE_API_KEY: "unit-test-placeholder" })).toEqual({
      baseURL: "https://ai.gateway.lovable.dev/v1",
      model: "openai/gpt-6-astra",
      apiKey: "unit-test-placeholder",
      useChatCompletions: false,
      headers: {
        "Lovable-API-Key": "unit-test-placeholder",
        "X-Lovable-AIG-SDK": "vercel-ai-sdk",
      },
      providerOptions: {
        openai: {
          forceReasoning: true,
          reasoningEffort: "low",
          reasoningSummary: "auto",
          store: false,
          include: ["reasoning.encrypted_content"],
        },
      },
      limits: { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
    });
  });

  it("uses an OpenAI-compatible override without Lovable headers or reasoning options by default", () => {
    const config = resolveAiConfig({
      AI_API_KEY: "unit-test-placeholder",
      AI_MODEL: "compatible-model",
    });
    expect(config).toEqual({
      baseURL: "https://api.openai.com/v1",
      model: "compatible-model",
      apiKey: "unit-test-placeholder",
      useChatCompletions: false,
      headers: undefined,
      providerOptions: { openai: { store: false } },
      limits: { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
    });
  });

  it("honors a custom base URL and includes reasoning options only when enabled", () => {
    const config = resolveAiConfig({
      AI_API_KEY: "unit-test-placeholder",
      AI_MODEL: "compatible-model",
      AI_BASE_URL: "https://provider.example.invalid/v1",
      AI_REASONING: "true",
    });
    expect(config.baseURL).toBe("https://provider.example.invalid/v1");
    expect(config.useChatCompletions).toBe(true);
    expect(config.headers).toBeUndefined();
    expect(config.providerOptions?.openai).toMatchObject({
      forceReasoning: true,
      reasoningEffort: "low",
    });
  });

  it("selects Chat Completions for Google's OpenAI-compatible Gemini endpoint", () => {
    const config = resolveAiConfig({
      AI_API_KEY: "unit-test-placeholder",
      AI_MODEL: "gemini-2.5-flash",
      AI_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      AI_REASONING: "false",
    });
    expect(config).toMatchObject({
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      model: "gemini-2.5-flash",
      useChatCompletions: true,
      providerOptions: { openai: { reasoningEffort: "none" } },
    });
    expect(config.providerOptions?.openai).toEqual({ reasoningEffort: "none" });
    expect("fetch" in config && config.fetch).toBeTypeOf("function");
  });

  it("uses the documented extraction defaults", () => {
    expect(AI_DEFAULT_LIMITS).toEqual({
      timeoutMs: 45_000,
      maxRetries: 2,
      totalDeadlineMs: 90_000,
    });
  });

  it("normalizes OpenAI strict JSON Schema fields for Gemini while retaining nullable types", () => {
    const normalized = normalizeGeminiRequestBody({
      model: "gemini-2.5-flash",
      store: false,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "extract",
          strict: true,
          schema: {
            type: "object",
            properties: {
              count: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
              label: { type: ["string", "null"] },
            },
            required: ["count", "label"],
            additionalProperties: false,
            $schema: "http://json-schema.org/draft-07/schema#",
          },
        },
      },
    });

    const format = normalized["response_format"] as {
      json_schema: {
        strict?: boolean;
        schema: Record<string, unknown> & { properties: Record<string, unknown> };
      };
    };
    expect(normalized["store"]).toBeUndefined();
    expect(format.json_schema.strict).toBeUndefined();
    expect(format.json_schema.schema["additionalProperties"]).toBeUndefined();
    expect(format.json_schema.schema["$schema"]).toBeUndefined();
    expect(format.json_schema.schema["properties"]["count"]).toEqual({
      type: ["integer", "null"],
      minimum: 0,
    });
    expect(format.json_schema.schema["properties"]["label"]).toEqual({ type: ["string", "null"] });
  });

  it("throws the standard configuration error when no key is configured", () => {
    expect(() => resolveAiConfig({})).toThrow("AI is not configured.");
  });

  it("requires a model when an override key is set", () => {
    expect(() => resolveAiConfig({ AI_API_KEY: "unit-test-placeholder" })).toThrow(
      "AI is not configured.",
    );
  });

  it("resolves defaults, valid values and invalid limit fallbacks", () => {
    expect(resolveAiLimits({})).toEqual({
      timeoutMs: 45_000,
      maxRetries: 2,
      totalDeadlineMs: 90_000,
    });
    expect(
      resolveAiLimits({
        AI_TIMEOUT_MS: "5000",
        AI_MAX_RETRIES: "4",
        AI_TOTAL_DEADLINE_MS: "180000",
      }),
    ).toEqual({ timeoutMs: 5000, maxRetries: 4, totalDeadlineMs: 180000 });
    expect(
      resolveAiLimits({ AI_TIMEOUT_MS: "junk", AI_MAX_RETRIES: "5", AI_TOTAL_DEADLINE_MS: "9" }),
    ).toEqual({ timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 });
  });

  it("disables SDK retries so only the wrapper retries", () => {
    expect(AI_SDK_MAX_RETRIES).toBe(0);
  });

  it("adds opt-in override reasoning effort only when configured", () => {
    const config = resolveAiConfig({
      AI_API_KEY: "unit-test-placeholder",
      AI_MODEL: "compatible",
      AI_REASONING_EFFORT: "low",
    });
    expect(config.providerOptions?.openai).toMatchObject({ reasoningEffort: "low" });
  });

  it("applies the same limit overrides to both configured paths", () => {
    const limits = { timeoutMs: 8_000, maxRetries: 1, totalDeadlineMs: 30_000 };
    expect(
      resolveAiConfig({
        LOVABLE_API_KEY: "unit-test-placeholder",
        AI_TIMEOUT_MS: "8000",
        AI_MAX_RETRIES: "1",
        AI_TOTAL_DEADLINE_MS: "30000",
      }).limits,
    ).toEqual(limits);
    expect(
      resolveAiConfig({
        AI_API_KEY: "unit-test-placeholder",
        AI_MODEL: "compatible",
        AI_TIMEOUT_MS: "8000",
        AI_MAX_RETRIES: "1",
        AI_TOTAL_DEADLINE_MS: "30000",
      }).limits,
    ).toEqual(limits);
  });

  it.each([
    [{ name: "TimeoutError", message: "timed out" }, "timeout", true],
    [{ statusCode: 429 }, "rate_limited", true],
    [{ statusCode: 429, responseHeaders: { "retry-after": "3" } }, "rate_limited", true],
    [{ statusCode: 408 }, "provider_unavailable", true],
    ...[500, 502, 503, 504].map((statusCode) => [{ statusCode }, "provider_unavailable", true]),
    ...[400, 401, 403, 404, 422].map((statusCode) => [
      { statusCode },
      statusCode === 400 || statusCode === 422 ? "bad_request" : "auth_or_config",
      false,
    ]),
    [{ message: "fetch failed" }, "provider_unavailable", true],
    [{ name: "NoObjectGeneratedError", message: "No object generated" }, "bad_output", true],
    [{ message: "safety blocked" }, "bad_output", false],
    [{ message: "odd" }, "unknown", false],
  ] as Array<[unknown, string, boolean]>)("classifies %j", (error, kind, retryable) => {
    expect(classifyAiError(error)).toMatchObject({ kind, retryable });
  });

  it("retries transient failures with full jitter and returns later success", async () => {
    let calls = 0;
    const delays: number[] = [];
    const result = await withAiRetry(
      async (_signal, attempt) => {
        calls = attempt;
        if (attempt < 3) throw { statusCode: 503 };
        return "ok";
      },
      { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
      {
        sleep: async (ms) => {
          delays.push(ms);
        },
        random: () => 0.5,
      },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(delays).toEqual([500, 1000]);
  });

  it("retries timeout and honors Retry-After within the cap", async () => {
    const waits: number[] = [];
    let tries = 0;
    const result = await withAiRetry(
      async () => {
        tries++;
        if (tries === 1) throw { name: "TimeoutError", message: "timed out" };
        if (tries === 2) throw { statusCode: 429, headers: { "retry-after": "2" } };
        return "ready";
      },
      { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0,
      },
    );
    expect(result).toBe("ready");
    expect(waits).toEqual([0, 2_000]);
  });

  it("retries unparsable structured output at most once", async () => {
    let attempts = 0;
    await expect(
      withAiRetry(
        async () => {
          attempts++;
          throw { name: "NoObjectGeneratedError", message: "No object generated" };
        },
        { timeoutMs: 45_000, maxRetries: 4, totalDeadlineMs: 90_000 },
        { sleep: async () => undefined },
      ),
    ).rejects.toMatchObject({ kind: "bad_output" });
    expect(attempts).toBe(2);
  });

  it("does not retry non-retryable errors and respects Retry-After caps", async () => {
    let calls = 0;
    await expect(
      withAiRetry(
        async () => {
          calls++;
          throw { statusCode: 400 };
        },
        { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
        { sleep: async () => undefined },
      ),
    ).rejects.toMatchObject({ kind: "bad_request" });
    expect(calls).toBe(1);
    await expect(
      withAiRetry(
        async () => {
          throw { statusCode: 429, headers: { "retry-after": "9" } };
        },
        { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
        { sleep: async () => undefined },
      ),
    ).rejects.toMatchObject({ kind: "rate_limited" });
  });

  it("stops when Retry-After cannot fit inside the remaining deadline", async () => {
    let now = 0;
    await expect(
      withAiRetry(
        async () => {
          now = 74_000;
          throw { statusCode: 429, headers: { "retry-after": "7" } };
        },
        { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
        { now: () => now, sleep: async () => undefined },
      ),
    ).rejects.toMatchObject({
      kind: "rate_limited",
      message: expect.stringContaining("7 seconds"),
    });
  });

  it("stops when the deadline has less than ten seconds remaining", async () => {
    let now = 0;
    let calls = 0;
    await expect(
      withAiRetry(
        async () => {
          calls++;
          now = 80_001;
          throw { statusCode: 503 };
        },
        { timeoutMs: 45_000, maxRetries: 2, totalDeadlineMs: 90_000 },
        { now: () => now, sleep: async () => undefined },
      ),
    ).rejects.toMatchObject({ kind: "timeout" });
    expect(calls).toBe(1);
  });

  it("keeps full master lists at the threshold and caps deterministic filtering above it", () => {
    const doctors = Array.from({ length: 201 }, (_, i) => ({
      id: `D${i}`,
      name: i === 200 ? "Unique Specialist" : `Clinician ${i}`,
      specialty: i === 200 ? "Cardiology" : null,
      clinic: null,
      city: null,
    }));
    const products = Array.from({ length: 101 }, (_, i) => ({
      id: `P${i}`,
      name: i === 100 ? "TargetDrug" : `Item ${i}`,
    }));
    expect(
      prefilterMaster("unmatched note", {
        doctors: doctors.slice(0, 200),
        products: products.slice(0, 100),
      }).doctors,
    ).toHaveLength(200);
    const filtered = prefilterMaster("Cardiology TargetDrug", { doctors, products });
    expect(filtered.doctors.some((d) => d.id === "D200")).toBe(true);
    expect(filtered.products.some((p) => p.id === "P100")).toBe(true);
    expect(filtered.doctors.length).toBeLessThanOrEqual(120);
    expect(filtered.products.length).toBeLessThanOrEqual(80);
  });
});

describe("AI reliability v2", () => {
  it.each([
    "ETIMEDOUT",
    "ENETUNREACH",
    "EHOSTUNREACH",
    "EAI_AGAIN",
    "ECONNRESET",
    "ECONNREFUSED",
    "ECONNABORTED",
    "EPIPE",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_SOCKET",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "ERR_STREAM_PREMATURE_CLOSE",
  ])("classifies wrapped and bare %s", (code) => {
    for (const error of [{ code }, { message: "fetch failed", cause: { code } }]) {
      expect(classifyAiError(error)).toEqual({ kind: "provider_unavailable", retryable: true });
    }
  });

  it.each(["terminated", "Cannot connect to API", "other side closed", "premature close"])(
    "recognizes %s with or without a cause",
    (message) => {
      for (const cause of [undefined, { cause: { code: "UND_ERR_SOCKET" } }]) {
        expect(classifyAiError({ message, cause }).retryable).toBe(true);
      }
    },
  );

  it.each(["CERT_HAS_EXPIRED", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"])(
    "rejects TLS error %s even when the wrapper is retryable",
    (code) => {
      for (const error of [
        { code },
        { message: "Cannot connect to API", isRetryable: true, cause: { code } },
      ]) {
        expect(classifyAiError(error)).toEqual({ kind: "auth_or_config", retryable: false });
      }
    },
  );

  it("uses the SDK retry hint when the cause has no known code", () => {
    expect(classifyAiError({ cause: { isRetryable: true } })).toEqual({
      kind: "provider_unavailable",
      retryable: true,
    });
  });

  it.each(["gemini-2.5-pro-preview", "google/gemini-3-pro", "gemini-3.1-flash", "gemini-3"])(
    "omits automatic and explicit none for %s",
    (model) => {
      const baseURL = "https://generativelanguage.googleapis.com/v1beta/openai";
      expect(buildAiProviderOptions(model, baseURL, {})).toBeUndefined();
      expect(
        buildAiProviderOptions(model, baseURL, { AI_REASONING_EFFORT: "none" }),
      ).toBeUndefined();
    },
  );

  it("resolves fallback capabilities and keeps credentials scoped to their provider", () => {
    const env = {
      AI_MODEL: "gemini-2.5-flash",
      AI_API_KEY: "primary-placeholder",
      AI_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai",
      AI_FALLBACK_MODEL: "gemini-2.5-pro",
    };
    const primary = resolveAiConfig(env);
    expect(resolveAiFallback(env, primary)).toMatchObject({
      model: env.AI_FALLBACK_MODEL,
      apiKey: env.AI_API_KEY,
      baseURL: env.AI_BASE_URL,
      providerOptions: undefined,
    });
    expect(() =>
      resolveAiFallback({ ...env, AI_FALLBACK_BASE_URL: "https://fallback.invalid" }, primary),
    ).toThrow(expect.objectContaining({ kind: "auth_or_config" }));
    expect(
      resolveAiFallback(
        {
          ...env,
          AI_FALLBACK_MODEL: "compatible",
          AI_FALLBACK_BASE_URL: "https://fallback.invalid",
          AI_FALLBACK_API_KEY: "fallback-placeholder",
        },
        primary,
      ),
    ).toMatchObject({
      model: "compatible",
      apiKey: "fallback-placeholder",
      baseURL: "https://fallback.invalid",
      providerOptions: { openai: { store: false } },
    });
  });

  const limits = { timeoutMs: 5_000, maxRetries: 4, totalDeadlineMs: 90_000 };

  it("exhausts primary retries and succeeds on fallback within the shared deadline", async () => {
    let time = 0;
    const calls: number[] = [];
    const result = await withAiFailover(
      async (_signal, attempt) => {
        calls.push(attempt);
        throw { statusCode: 503 };
      },
      async (_signal, attempt) => {
        calls.push(attempt);
        return "fallback";
      },
      limits,
      {
        now: () => time,
        sleep: async (delay) => {
          time += delay;
        },
        random: () => 0.5,
      },
    );
    expect(result).toBe("fallback");
    expect(calls).toEqual([1, 2, 3, 4, 5, 6]);
    expect(time).toBe(7_500);
  });

  it("bounds worst-case production attempts at five primary calls plus one fallback", async () => {
    let time = 0;
    const primary = vi.fn(async () => {
      time += 30_001; // Consecutive failures never all fit in the breaker window.
      throw { statusCode: 503 };
    });
    const fallback = vi.fn(async () => {
      throw { code: "ECONNRESET", cause: { code: "DO_NOT_LOG" } };
    });
    await expect(
      withAiFailover(
        primary,
        fallback,
        { ...limits, timeoutMs: 45_000, totalDeadlineMs: 180_000 },
        {
          now: () => time,
          breaker: createAiCircuitBreaker(() => time),
          sleep: async () => {},
          random: () => 0,
        },
      ),
    ).rejects.toMatchObject({ errorCode: "ECONNRESET" });
    expect(primary).toHaveBeenCalledTimes(5);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("skips fallback when less than ten seconds remain", async () => {
    let time = 0;
    const fallback = vi.fn();
    const primary = async () => {
      time = 81_000;
      throw { statusCode: 503 };
    };
    await expect(
      withAiFailover(primary, fallback, { ...limits, maxRetries: 0 }, { now: () => time }),
    ).rejects.toMatchObject({ kind: "timeout" });
    expect(fallback).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 404, 422])(
    "never fails over HTTP %s despite a retry hint",
    async (statusCode) => {
      const primary = vi.fn(async () => {
        throw { statusCode, isRetryable: true, cause: { code: "ECONNRESET" } };
      });
      const fallback = vi.fn();
      await expect(withAiFailover(primary, fallback, limits)).rejects.toMatchObject({
        kind: [400, 422].includes(statusCode) ? "bad_request" : "auth_or_config",
      });
      expect(primary).toHaveBeenCalledTimes(1);
      expect(fallback).not.toHaveBeenCalled();
    },
  );

  it("allows one fallback for unparsable output and none for safety blocks", async () => {
    const fallback = vi.fn(async () => {
      throw { name: "NoObjectGeneratedError" };
    });
    const primary = vi.fn(async () => {
      throw { name: "NoObjectGeneratedError" };
    });
    await expect(
      withAiFailover(primary, fallback, limits, { sleep: async () => {} }),
    ).rejects.toMatchObject({ kind: "bad_output" });
    expect(primary).toHaveBeenCalledTimes(2);
    expect(fallback).toHaveBeenCalledTimes(1);
    fallback.mockClear();
    await expect(
      withAiFailover(
        async () => {
          throw { message: "safety blocked" };
        },
        fallback,
        limits,
      ),
    ).rejects.toMatchObject({ kind: "bad_output" });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("opens on the third retryable failure, allows one probe, and closes on probe success", async () => {
    let time = 0;
    const breaker = createAiCircuitBreaker(() => time);
    const primary = vi.fn(async () => {
      throw { statusCode: 503 };
    });
    const fallback = vi.fn(async () => "fallback");
    const options = { breaker, now: () => time, sleep: async () => {}, random: () => 0 };
    expect(await withAiFailover(primary, fallback, limits, options)).toBe("fallback");
    expect(primary).toHaveBeenCalledTimes(3);
    time = 59_999;
    expect(await withAiFailover(primary, fallback, limits, options)).toBe("fallback");
    expect(primary).toHaveBeenCalledTimes(3);
    time = 60_000;
    const finish = breaker.startAttempt();
    expect(finish).toBeTypeOf("function");
    expect(breaker.startAttempt()).toBeUndefined();
    finish?.(true);
    expect(breaker.startAttempt()).toBeUndefined();
    time = 120_000;
    expect(await withAiFailover(async () => "primary", fallback, limits, options)).toBe("primary");
    expect(breaker.canRetry()).toBe(true);
  });

  it("does not count failures older than 60 seconds", () => {
    let time = 0;
    const breaker = createAiCircuitBreaker(() => time);
    breaker.startAttempt()?.(true);
    time = 40_000;
    breaker.startAttempt()?.(true);
    time = 80_000;
    breaker.startAttempt()?.(true);
    expect(breaker.canRetry()).toBe(true);
  });

  it("does not restart the budget for fallback or wait for an unresponsive model", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const primary = vi.fn(async () => {
        throw { statusCode: 503 };
      });
      const fallback = vi.fn(() => new Promise<never>(() => {}));
      const result = withAiFailover(
        primary,
        fallback,
        { timeoutMs: 45_000, maxRetries: 1, totalDeadlineMs: 12_000 },
        { random: () => 0.5 },
      );
      const assertion = expect(result).rejects.toMatchObject({ kind: "timeout" });
      await vi.advanceTimersByTimeAsync(12_000);
      await assertion;
      expect(primary).toHaveBeenCalledTimes(2);
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(Date.now()).toBe(12_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
