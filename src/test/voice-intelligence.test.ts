import { describe, expect, it, vi } from "vitest";
import {
  sarvamProvider,
  voiceIntelligenceConfig,
  voiceKeyterms,
  parseVoiceClip,
  claimVoiceRequest,
} from "@/lib/voice-intelligence.server";

describe("Sarvam voice provider", () => {
  it("auto-detects language for English output and the source transcript", async () => {
    const transcript = "Discussed Cardiovex, POB and PTR.";
    const mixedSource = "Doctor ne Cardiovex ka PTR poochha.";
    const request = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
      const mode = (options?.body as FormData).get("mode");
      return Response.json({ transcript: mode === "codemix" ? mixedSource : transcript });
    });
    const terms = voiceKeyterms(["Cardiovex"], '["ExampleBrand", "cardiovex"]');
    const provider = sarvamProvider("synthetic-key", request);
    const actual = await provider.transcribe(new Blob(["fixture"], { type: "audio/webm" }), terms);
    expect(actual).toEqual({
      transcript,
      originalTranscript: mixedSource,
    });
    expect(
      request.mock.calls.map(([, options]) => (options?.body as FormData).get("mode")),
    ).toEqual(["translate", "codemix"]);
    for (const [url, options] of request.mock.calls) {
      expect(url).toBe("https://api.sarvam.ai/speech-to-text");
      expect(options?.headers).toEqual({ "api-subscription-key": "synthetic-key" });
      const form = options?.body as FormData;
      expect(form.get("model")).toBe("saaras:v4");
      expect(form.get("language_code")).toBe(null);
      expect(JSON.parse(String(form.get("keyterms")))).toEqual(
        expect.arrayContaining(["PTR", "POB", "ExampleBrand", "cardiovex"]),
      );
      expect((form.get("file") as File).type).toBe("audio/webm");
    }
  });

  it("bounds keyterms to the provider limits", () => {
    const terms = voiceKeyterms([
      "x".repeat(65),
      ...Array.from({ length: 80 }, (_, i) => "Brand " + i),
    ]);
    expect(terms).toHaveLength(50);
    expect(terms.every((term) => term.length <= 64)).toBe(true);
  });

  it("requires an opted-in organization and a server-only key", () => {
    const env = {
      FIELDIQ_VOICE_PROVIDER: "sarvam",
      FIELDIQ_VOICE_ORGANIZATIONS: "one, two",
      SARVAM_API_KEY: "fixture",
    };
    expect(voiceIntelligenceConfig(env, "two")).toEqual({ apiKey: "fixture" });
    expect(voiceIntelligenceConfig(env, "three")).toBeNull();
    expect(voiceIntelligenceConfig({ ...env, SARVAM_API_KEY: "" }, "two")).toBeNull();
  });

  it("surfaces provider errors without including the provider response or retrying", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("private upstream details", { status: 429 }));
    await expect(
      sarvamProvider("synthetic-key", request).transcribe(
        new Blob(["fixture"], { type: "audio/webm" }),
        [],
      ),
    ).rejects.toThrow("Speech provider unavailable");
    expect(request).toHaveBeenCalledTimes(2);
  });
});

it("rejects empty, unsupported, oversized, and malformed uploads before provider use", () => {
  const data = new FormData();
  for (const audio of [
    new Blob([], { type: "audio/webm" }),
    new Blob(["fake"], { type: "text/plain" }),
    new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: "audio/webm" }),
  ]) {
    data.set("audio", audio);
    expect(parseVoiceClip(data)).toBeNull();
  }
  data.set("audio", new Blob(["fixture"], { type: "audio/webm" }));
  expect(parseVoiceClip(data)?.file.type).toBe("audio/webm");
});

it("blocks concurrent duplicates and caps bursts per profile independently", () => {
  const now = Date.now();
  const release = claimVoiceRequest("fixture-profile-a", now);
  expect(release).toBeTypeOf("function");
  expect(claimVoiceRequest("fixture-profile-a", now)).toBeNull();
  claimVoiceRequest("fixture-profile-b", now)?.();
  release?.();
  for (let i = 0; i < 5; i++) claimVoiceRequest("fixture-profile-a", now)?.();
  expect(claimVoiceRequest("fixture-profile-a", now)).toBeNull();
  expect(claimVoiceRequest("fixture-profile-a", now + 60_000)).toBeTypeOf("function");
});
