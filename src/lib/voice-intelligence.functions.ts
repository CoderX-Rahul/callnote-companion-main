import { createServerFn } from "@tanstack/react-start";
import { requireMrProfile } from "./mr-auth";
export const getVoiceIntelligenceAvailability = createServerFn({ method: "GET" })
  .middleware([requireMrProfile])
  .handler(async ({ context }) => {
    const { voiceIntelligenceConfig } = await import("./voice-intelligence.server");
    return Boolean(voiceIntelligenceConfig(process.env, context.profile.organization_id));
  });

export const transcribeVoiceClip = createServerFn({ method: "POST" })
  .middleware([requireMrProfile])
  .validator((value: FormData) => {
    if (!(value instanceof FormData)) throw new Error("Expected a speech clip.");
    return value;
  })
  .handler(async ({ data, context }) => {
    const unavailable = {
      ok: false as const,
      message: "Online dictation is unavailable. You can continue typing.",
    };
    const {
      voiceIntelligenceConfig,
      sarvamProvider,
      voiceKeyterms,
      parseVoiceClip,
      claimVoiceRequest,
    } = await import("./voice-intelligence.server");
    const organization = context.profile.organization_id;
    const config = voiceIntelligenceConfig(process.env, organization);
    if (!config || data.get("userId") !== context.userId) return unavailable;
    const clip = parseVoiceClip(data);
    if (!clip)
      return {
        ok: false as const,
        message: "Record a short clip in a supported browser and try again.",
      };
    const release = claimVoiceRequest(context.profile.id);
    if (!release)
      return {
        ok: false as const,
        message:
          "Voice is already processing or has reached its short-term limit. Please wait before retrying.",
      };
    const started = Date.now();
    let success = false;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { loadCompanyCatalog } = await import("./pob-db");
      const catalog = await loadCompanyCatalog(supabaseAdmin, organization);
      // Only the verified organization can choose its vocabulary setting.
      const dictionary =
        process.env["FIELDIQ_VOICE_TERMS_" + organization.replaceAll("-", "_").toUpperCase()];
      const terms = voiceKeyterms(
        catalog.products.map((product) => product.name),
        dictionary,
      );
      const { transcript, originalTranscript } = await sarvamProvider(config.apiKey).transcribe(
        clip.file,
        terms,
      );
      if (!transcript.trim() || !originalTranscript.trim())
        return { ok: false as const, message: "No speech was recognized. Try another recording." };
      success = true;
      return { ok: true as const, transcript, originalTranscript };
    } catch {
      return {
        ok: false as const,
        message: "Transcription failed. You can retry the clip or continue typing.",
      };
    } finally {
      release();
      const rate = Number(process.env["FIELDIQ_VOICE_COST_INR_PER_MINUTE"]);
      const estimatedCostInr =
        clip.clientElapsedMs && Number.isFinite(rate) && rate > 0
          ? Number(((clip.clientElapsedMs / 60_000) * rate * 2).toFixed(4))
          : undefined;
      console.info("[voice-usage]", {
        provider: "sarvam",
        bytes: clip.file.size,
        clientElapsedMs: clip.clientElapsedMs,
        estimatedCostInr,
        elapsedMs: Date.now() - started,
        success,
      });
    }
  });
