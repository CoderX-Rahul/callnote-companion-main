import { createServerFn } from "@tanstack/react-start";
import { requireMrProfile } from "./mr-auth";

const activeSpeakers = new Set<string>();

function localSpeechEnabled() {
  if (!import.meta.env.DEV || process.platform !== "win32") return false;
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(
      new URL(process.env["SUPABASE_URL"] ?? "").hostname,
    );
  } catch {
    return false;
  }
}

export const getLocalSpeechAvailability = createServerFn({ method: "GET" })
  .middleware([requireMrProfile])
  .handler(localSpeechEnabled);

export const transcribeLocalSpeech = createServerFn({ method: "POST" })
  .middleware([requireMrProfile])
  .inputValidator((input: FormData) => {
    if (!(input instanceof FormData)) throw new Error("Invalid speech input.");
    const audio = input.get("audio");
    const owner = input.get("owner");
    const sampleRate = Number(input.get("sampleRate"));
    if (
      !(audio instanceof File) ||
      !audio.size ||
      audio.size % 2 !== 0 ||
      audio.size > 1_200_000 ||
      ![16000, 44100, 48000].includes(sampleRate) ||
      audio.size > sampleRate * 12 ||
      typeof owner !== "string"
    )
      throw new Error("Invalid speech clip.");
    return { audio, owner, sampleRate };
  })
  .handler(async ({ data, context }) => {
    if (!localSpeechEnabled() || data.owner !== context.userId)
      return { status: "unavailable" as const };
    if (activeSpeakers.has(context.userId) || activeSpeakers.size >= 3) {
      return { status: "unavailable" as const };
    }
    activeSpeakers.add(context.userId);
    try {
      const { recognizeWindowsSpeech } = await import("./windows-speech.server");
      const text = await recognizeWindowsSpeech(
        new Uint8Array(await data.audio.arrayBuffer()),
        data.sampleRate,
      );
      return { status: "ok" as const, text };
    } catch {
      return { status: "unavailable" as const };
    } finally {
      activeSpeakers.delete(context.userId);
    }
  });
