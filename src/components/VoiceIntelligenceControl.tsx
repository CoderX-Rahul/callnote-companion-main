import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  voiceAudioExtensions,
  voiceAuthChanging,
  voiceClipLimitMs,
  voiceClipMaxBytes,
} from "@/lib/voice-intelligence";
import {
  getVoiceIntelligenceAvailability,
  transcribeVoiceClip,
} from "@/lib/voice-intelligence.functions";

type Capture = {
  recorder: MediaRecorder;
  stream: MediaStream;
  started: number;
  audio: AudioContext | undefined;
};

export function VoiceIntelligenceControl({
  userId,
  disabled,
  onUse,
  onBusy,
}: {
  userId: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onUse: (edited: string, original: string) => string | undefined;
}) {
  const availability = useServerFn(getVoiceIntelligenceAvailability);
  const submit = useServerFn(transcribeVoiceClip);
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<"idle" | "permission" | "recording" | "paused" | "uploading">(
    "idle",
  );
  const [clip, setClip] = useState<{ audio: Blob; elapsedMs: number }>();
  const [original, setOriginal] = useState("");
  const [edited, setEdited] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [message, setMessage] = useState("");
  const capture = useRef<Capture | undefined>(undefined);
  const operation = useRef(0);
  const working = useRef(false);

  useEffect(() => {
    let current = true;
    const operationRef = operation;
    void availability()
      .then((allowed) => {
        if (current) setEnabled(allowed);
      })
      .catch(() => {});
    const releaseCapture = () => {
      operationRef.current++;
      if (capture.current) {
        const { recorder, stream, audio } = capture.current;
        if (recorder.state !== "inactive") recorder.stop();
        stream.getTracks().forEach((track) => track.stop());
        if (audio) void audio.close().catch(() => {});
      }
    };
    const onAuthChanging = () => {
      current = false;
      releaseCapture();
      working.current = false;
      setEnabled(false);
      setOpen(false);
      setPhase("idle");
      setClip(undefined);
      setOriginal("");
      setEdited("");
    };
    window.addEventListener(voiceAuthChanging, onAuthChanging);
    return () => {
      current = false;
      window.removeEventListener(voiceAuthChanging, onAuthChanging);
      releaseCapture();
    };
  }, [availability, userId]);

  useEffect(() => {
    onBusy(phase !== "idle");
  }, [phase, onBusy]);

  function stop() {
    const current = capture.current;
    if (current && current.recorder.state !== "inactive") current.recorder.stop();
    current?.stream.getTracks().forEach((track) => track.stop());
  }

  async function start() {
    if (working.current || disabled) return;
    if (!navigator.onLine) {
      setMessage("Online dictation is offline. You can still type and save locally.");
      return;
    }
    if (
      !window.isSecureContext ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setMessage("Microphone capture needs HTTPS or localhost and a supported browser.");
      return;
    }
    const mimeType = Object.keys(voiceAudioExtensions).find((type) =>
      MediaRecorder.isTypeSupported(type),
    );
    if (!mimeType) {
      setMessage("This browser does not offer a supported audio format.");
      return;
    }
    working.current = true;
    const token = ++operation.current;
    setPhase("permission");
    setMessage("");
    let stream: MediaStream | undefined;
    let audio: AudioContext | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (operation.current !== token) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
      const current: Capture = { recorder, stream, started: Date.now(), audio: undefined };
      capture.current = current;
      const chunks: Blob[] = [];
      let failed = false;
      let bytes = 0;
      let meter: AnalyserNode | undefined;
      try {
        audio = new AudioContext();
        current.audio = audio;
        meter = audio.createAnalyser();
        audio.createMediaStreamSource(stream).connect(meter);
        void audio.resume().catch(() => {});
      } catch {
        /* A meter is optional. */
      }
      const samples = meter ? new Uint8Array(meter.fftSize) : undefined;
      function release() {
        clearInterval(clock);
        current.stream.getTracks().forEach((track) => track.stop());
        if (current.audio) void current.audio.close().catch(() => {});
        if (capture.current === current) capture.current = undefined;
      }
      recorder.ondataavailable = ({ data }) => {
        bytes += data.size;
        if (bytes <= voiceClipMaxBytes && data.size) chunks.push(data);
        else if (bytes > voiceClipMaxBytes) {
          failed = true;
          stop();
        }
      };
      recorder.onerror = () => {
        failed = true;
        stop();
      };
      recorder.onstop = () => {
        release();
        if (operation.current !== token) return;
        working.current = false;
        setPhase("idle");
        setLevel(0);
        const recording = new Blob(chunks, { type: mimeType });
        const elapsedMs = Date.now() - current.started;
        if (!failed && recording.size && elapsedMs <= 30_000) {
          setClip({ audio: recording, elapsedMs: Math.max(elapsedMs, 1) });
        } else setMessage("The recording was empty, interrupted, or too long. Please retake it.");
      };
      stream.getAudioTracks().forEach((track) =>
        track.addEventListener(
          "ended",
          () => {
            if (recorder.state !== "inactive") {
              failed = true;
              stop();
            }
          },
          { once: true },
        ),
      );
      recorder.start(250);
      const clock = setInterval(() => {
        const elapsed = Date.now() - current.started;
        if (elapsed >= voiceClipLimitMs) {
          stop();
          return;
        }
        setSeconds(Math.floor(elapsed / 1000));
        if (meter && samples && recorder.state === "recording") {
          meter.getByteTimeDomainData(samples);
          const energy = samples.reduce((sum, sample) => sum + ((sample - 128) / 128) ** 2, 0);
          setLevel(Math.min(1, Math.sqrt(energy / samples.length) * 5));
        } else setLevel(0);
      }, 100);
      setClip(undefined);
      setOriginal("");
      setEdited("");
      setSeconds(0);
      setPhase("recording");
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (audio) void audio.close().catch(() => {});
      if (operation.current !== token) return;
      capture.current = undefined;
      working.current = false;
      setPhase("idle");
      setMessage(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Microphone permission was denied. Check your browser settings or continue typing."
          : "The microphone could not start. Check that it is available or continue typing.",
      );
    }
  }

  async function upload() {
    if (!clip || working.current || disabled) return;
    if (!navigator.onLine) {
      setMessage("Reconnect to transcribe this recording, or continue typing.");
      return;
    }
    working.current = true;
    const token = ++operation.current;
    setPhase("uploading");
    setMessage("");
    try {
      const data = new FormData();
      data.append("audio", clip.audio);
      data.append("elapsedMs", String(clip.elapsedMs));
      data.append("userId", userId);
      const result = await submit({ data });
      if (operation.current !== token) return;
      if (result.ok) {
        setOriginal(result.originalTranscript);
        setEdited(result.transcript);
        setClip(undefined);
      } else setMessage(result.message);
    } catch {
      if (operation.current === token)
        setMessage("The connection was interrupted. Retry or continue typing.");
    } finally {
      if (operation.current === token) {
        setPhase("idle");
        working.current = false;
      }
    }
  }

  function clear() {
    if (!window.confirm("Clear this voice recording and transcript?")) return;
    setClip(undefined);
    setOriginal("");
    setEdited("");
    setMessage("");
  }

  if (!enabled) return null;
  if (!open)
    return (
      <Button type="button" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        <Mic aria-hidden="true" /> Dictate with Sarvam
      </Button>
    );
  const recording = phase === "recording" || phase === "paused";
  return (
    <section
      aria-label="FieldIQ Voice"
      className="space-y-3 rounded-xl border bg-primary-soft p-4 text-sm"
    >
      <h2 className="font-semibold text-primary">FieldIQ Voice</h2>
      <p>
        Dictate your own post-visit observations. Leave out patient identifiers and private
        conversations. Audio stays here until you choose Send to Sarvam. Using a transcript saves
        both the original and edited note with the report. Sarvam detects the spoken language and
        returns English text for review.
      </p>
      {recording && (
        <>
          <p role="status">
            {phase === "paused" ? "Paused" : "Recording"} · {seconds}s / 25s
          </p>
          <meter aria-label="Microphone level" min={0} max={1} value={level} />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const recorder = capture.current?.recorder;
                if (recorder?.state === "paused") {
                  recorder.resume();
                  setPhase("recording");
                } else if (recorder?.state === "recording") {
                  recorder.pause();
                  setPhase("paused");
                }
              }}
            >
              {phase === "paused" ? "Resume" : "Pause"}
            </Button>
            <Button type="button" onClick={stop}>
              Stop
            </Button>
          </div>
        </>
      )}
      {phase === "permission" && <p role="status">Waiting for microphone permission…</p>}
      {phase === "uploading" && <p role="status">Transcribing with Sarvam…</p>}
      {phase === "idle" && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={disabled} onClick={() => void start()}>
            <Mic aria-hidden="true" /> {clip || original ? "Retake" : "Start recording"}
          </Button>
          {clip && (
            <Button type="button" disabled={disabled} onClick={() => void upload()}>
              Send to Sarvam
            </Button>
          )}
          {(clip || original) && (
            <Button type="button" variant="ghost" onClick={clear}>
              Clear
            </Button>
          )}
          {!clip && !original && (
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
          )}
        </div>
      )}
      {original && (
        <>
          <details>
            <summary>Original transcription</summary>
            <p className="whitespace-pre-wrap break-words">{original}</p>
          </details>
          <label className="block">
            Review English text
            <textarea
              className="mt-1 w-full rounded-md border bg-card p-2"
              rows={4}
              maxLength={5000}
              value={edited}
              onChange={(event) => setEdited(event.target.value)}
            />
          </label>
          <Button
            type="button"
            disabled={disabled || !edited.trim()}
            onClick={() => {
              const error = onUse(edited, original);
              if (error) setMessage(error);
              else {
                setOriginal("");
                setEdited("");
                setMessage("");
                setOpen(false);
              }
            }}
          >
            Use this note
          </Button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
