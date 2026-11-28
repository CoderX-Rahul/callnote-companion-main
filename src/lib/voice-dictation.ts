export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly [index: number]: { readonly transcript: string; readonly confidence?: number };
}

export interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorLike {
  readonly error: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  processLocally?: boolean;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives?: number;
  onstart?: (() => void) | null;
  onaudiostart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
  start(audioTrack?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionLike;
  available?(options: {
    langs: readonly string[];
    processLocally: true;
    quality: "dictation";
  }): Promise<string>;
  install?(options: {
    langs: readonly string[];
    processLocally: true;
    quality: "dictation";
  }): Promise<boolean>;
}

export interface SpeechRecognitionEnvironment {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
}

export function createSpeechRecognition(
  environment: SpeechRecognitionEnvironment,
  warn: (message: string) => void = (message) => console.warn(message),
): SpeechRecognitionLike | null {
  for (const property of ["SpeechRecognition", "webkitSpeechRecognition"] as const) {
    let candidate: unknown;
    try {
      candidate = environment[property];
    } catch {
      warn(`Could not inspect browser ${property}; trying the next speech API.`);
      continue;
    }
    if (typeof candidate !== "function") continue;

    try {
      return new (candidate as SpeechRecognitionConstructor)();
    } catch {
      // Presence on window is not proof that a host constructor is usable.
      warn(`Could not construct browser ${property}; trying the next speech API.`);
    }
  }
  return null;
}

export function appendTranscript(current: string, transcript: string): string {
  const addition = transcript.trim();
  if (!addition) return current;
  if (!current) return addition;
  if (!current.trim()) return `${current}${addition}`;
  return `${current}${/\s$/.test(current) ? "" : " "}${addition}`;
}

/** The browser provides the full list, with provisional text following finalized segments. */
export function latestInterimTranscript(results: ArrayLike<SpeechRecognitionResultLike>) {
  const segments: string[] = [];
  for (let index = results.length - 1; index >= 0; index--) {
    const result = results[index];
    if (result?.isFinal) break;
    const text = result?.[0]?.transcript.trim();
    if (text) segments.push(text);
  }
  return segments.reverse().join(" ");
}

export function microphoneConstraints(deviceId: string): MediaStreamConstraints {
  return { audio: deviceId ? { deviceId: { exact: deviceId } } : true };
}

export function createMicrophoneMeter(context: AudioContext, stream: MediaStream) {
  const analyser = context.createAnalyser();
  const input = context.createMediaStreamSource(stream);
  input.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return () => {
    analyser.getFloatTimeDomainData(samples);
    return samples.reduce((sum, value) => sum + value * value, 0) / samples.length >= 0.000036;
  };
}

/** Chromium exposes the audio-track overload on desktop only. */
export function supportsSpeechInputTrack(userAgent: string) {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return false;
  const chromium = userAgent.match(/(?:Chrome|Edg)\/(\d+)/i);
  return !!chromium && Number(chromium[1]) >= 135;
}
