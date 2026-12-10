import { voiceAudioExtensions, voiceClipMaxBytes } from "./voice-intelligence";

const pharmaTerms = [
  "RCPA",
  "POB",
  "PTR",
  "CFA",
  "medical representative",
  "primary sales",
  "secondary sales",
  "stockist",
  "chemist",
  "expiry returns",
  "product availability",
  "buy 10 get 1",
  "cardiology",
  "diabetes",
  "hypertension",
  "gastroenterology",
  "clinical evidence",
  "clinical trials",
  "dosage",
  "prescription",
  "fixed-dose combination",
];

export function voiceIntelligenceConfig(environment: NodeJS.ProcessEnv, organization: string) {
  const apiKey = environment["SARVAM_API_KEY"]?.trim();
  const allowed = environment["FIELDIQ_VOICE_ORGANIZATIONS"]?.split(",").map((id) => id.trim());
  if (
    environment["FIELDIQ_VOICE_PROVIDER"] !== "sarvam" ||
    !apiKey ||
    !allowed?.includes(organization)
  ) {
    return null;
  }
  return { apiKey };
}

export function voiceKeyterms(products: readonly string[], organizationTerms?: string) {
  let custom: unknown = [];
  if (organizationTerms) {
    try {
      custom = JSON.parse(organizationTerms);
    } catch {
      /* Use the catalog and defaults. */
    }
  }
  const vocabulary = Array.isArray(custom)
    ? custom.filter((term): term is string => typeof term === "string")
    : [];
  const seen = new Set<string>();
  return [...pharmaTerms, ...vocabulary, ...products]
    .map((term) => term.trim())
    .filter((term) => {
      const normalized = term.toLowerCase();
      if (!term || [...term].length > 64 || seen.has(normalized)) return false;
      seen.add(normalized);
      return true;
    })
    .slice(0, 50);
}

interface SpeechRecognitionProvider {
  transcribe(
    audio: Blob,
    keyterms: string[],
  ): Promise<{ transcript: string; originalTranscript: string }>;
}

export function sarvamProvider(apiKey: string, request = fetch): SpeechRecognitionProvider {
  async function recognize(
    audio: Blob,
    keyterms: string[],
    mode: "codemix" | "translate",
    signal: AbortSignal,
  ) {
    const extension = voiceAudioExtensions[audio.type.split(";")[0] ?? ""];
    if (!extension) throw new Error("Unsupported audio");
    const body = new FormData();
    body.append("file", audio, "note." + extension);
    body.append("model", "saaras:v4");
    body.append("mode", mode);
    body.append("keyterms", JSON.stringify(keyterms));
    const response = await request("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: { "api-subscription-key": apiKey },
      body,
      signal,
    });
    if (!response.ok) throw new Error("Speech provider unavailable");
    const result: { transcript?: unknown } = await response.json();
    if (typeof result.transcript !== "string" || result.transcript.length > 5000) {
      throw new Error("Invalid speech provider response");
    }
    return result.transcript;
  }
  return {
    async transcribe(audio, keyterms) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      try {
        const [transcript, originalTranscript] = await Promise.all([
          recognize(audio, keyterms, "translate", signal),
          recognize(audio, keyterms, "codemix", signal),
        ]);
        return { transcript, originalTranscript };
      } catch (error) {
        controller.abort();
        throw error;
      }
    },
  };
}

export function parseVoiceClip(data: FormData) {
  const file = data.get("audio");
  if (
    !(file instanceof Blob) ||
    file.size === 0 ||
    file.size > voiceClipMaxBytes ||
    !Object.hasOwn(voiceAudioExtensions, file.type.split(";")[0] ?? "")
  )
    return null;
  const elapsedMs = Number(data.get("elapsedMs"));
  return {
    file,
    clientElapsedMs:
      Number.isInteger(elapsedMs) && elapsedMs > 0 && elapsedMs <= 30_000 ? elapsedMs : undefined,
  };
}

// Local admission control. Provider-side spending limits are still needed for multi-instance deployments.
const activeProfiles = new Set<string>();
const recentAttempts = new Map<string, number[]>();

export function claimVoiceRequest(profile: string, now = Date.now()) {
  if (activeProfiles.has(profile)) return null;
  for (const [key, attempts] of recentAttempts) {
    if ((attempts.at(-1) ?? 0) <= now - 60_000) recentAttempts.delete(key);
  }
  const recent = (recentAttempts.get(profile) ?? []).filter((time) => time > now - 60_000);
  if (recent.length >= 6) return null;
  recentAttempts.set(profile, [...recent, now]);
  activeProfiles.add(profile);
  return () => {
    activeProfiles.delete(profile);
  };
}
