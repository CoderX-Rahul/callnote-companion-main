export const voiceAuthChanging = "fieldiq:voice-auth-changing";

export const voiceClipLimitMs = 25_000;
export const voiceClipMaxBytes = 2 * 1024 * 1024;
export const voiceAudioExtensions: Readonly<Record<string, string>> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
};
