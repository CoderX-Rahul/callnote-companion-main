import { useEffect, useRef, useState } from "react";

const silenceLimit = 30_000;
const speechSampleRate = 16000;

export function useLocalSpeech(
  transcribe: (frames: Int16Array, sampleRate: number) => Promise<string>,
  append: (text: string) => void,
) {
  const [state, setState] = useState<"idle" | "starting" | "listening" | "finishing">("idle");
  const [message, setMessage] = useState("");
  const session = useRef<{ stop: () => void; cancel: () => void } | undefined>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      session.current?.cancel();
    };
  }, []);

  async function start(deviceId: string) {
    if (session.current || !navigator.mediaDevices?.getUserMedia) return;
    setState("starting");
    setMessage("Opening the microphone for PC dictation...");
    let context: AudioContext | undefined;
    let stream: MediaStream | undefined;
    let processor: AudioWorkletNode | undefined;
    let cancelled = false;
    let stopping = false;
    let flushTimer: number | undefined;
    let flush: (() => void) | undefined;
    const release = () => {
      window.clearTimeout(flushTimer);
      if (processor) {
        processor.port.onmessage = null;
        processor.disconnect();
      }
      stream?.getTracks().forEach((track) => track.stop());
      if (context && context.state !== "closed") void context.close().catch(() => {});
    };
    const active = {
      stop: () => {
        if (stopping) return;
        stopping = true;
        if (mounted.current) setState("finishing");
        if (!processor || !flush) {
          active.cancel();
          if (mounted.current) setMessage("PC dictation stopped.");
          return;
        }
        processor.port.postMessage("flush");
        flushTimer = window.setTimeout(flush, 350);
      },
      cancel: () => {
        cancelled = true;
        release();
        if (session.current === active) session.current = undefined;
        if (mounted.current) setState("idle");
      },
    };
    session.current = active;
    try {
      context = new AudioContext();
      const resume = context.resume();
      // Attach a rejection handler immediately while waiting for microphone permission.
      void resume.catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
      });
      if (cancelled) {
        release();
        return;
      }
      await resume;
      await context.audioWorklet.addModule("/fieldiq-pcm-worklet.js");
      if (cancelled) {
        release();
        return;
      }
      processor = new AudioWorkletNode(context, "fieldiq-pcm");
      const sampleRate = context.sampleRate;
      let frames: Float32Array[] = [];
      let frameCount = 0;
      let trailingSilence = 0;
      let speechDetected = false;
      let lastSignal = performance.now();
      let pending = Promise.resolve();
      let pendingCount = 0;
      let receivedText = false;
      let failed = false;
      let flushed = false;

      function sendClip() {
        if (!speechDetected || cancelled || failed) return;
        const source = new Float32Array(frameCount);
        let offset = 0;
        for (const frame of frames) {
          source.set(frame, offset);
          offset += frame.length;
        }
        const ratio = sampleRate / speechSampleRate;
        const samples = new Int16Array(Math.floor(frameCount / ratio));
        for (let index = 0; index < samples.length; index++) {
          const first = Math.floor(index * ratio);
          const end = Math.min(frameCount, Math.max(first + 1, Math.floor((index + 1) * ratio)));
          let sum = 0;
          for (let input = first; input < end; input++) sum += source[input] ?? 0;
          const value = sum / (end - first);
          samples[index] = Math.max(-32768, Math.min(32767, value * 32768));
        }
        frames = [];
        frameCount = 0;
        speechDetected = false;
        trailingSilence = 0;
        if (pendingCount >= 3) {
          failed = true;
          if (mounted.current)
            setMessage(
              "PC dictation could not keep up. The text already received is in your note.",
            );
          active.stop();
          return;
        }
        pendingCount++;
        pending = pending.then(async () => {
          if (cancelled || failed) return;
          try {
            const text = await transcribe(samples, speechSampleRate);
            if (cancelled || !mounted.current || !text) return;
            receivedText = true;
            append(text);
            if (!stopping) setMessage("PC dictation is listening.");
          } catch {
            if (cancelled || !mounted.current) return;
            failed = true;
            setMessage(
              "PC transcription could not complete. The text already received is in your note.",
            );
            active.stop();
          } finally {
            pendingCount--;
          }
        });
      }

      flush = () => {
        if (cancelled || flushed) return;
        flushed = true;
        sendClip();
        release();
        void pending.then(() => {
          if (cancelled || !mounted.current) return;
          if (session.current === active) session.current = undefined;
          setState("idle");
          if (!failed)
            setMessage(
              receivedText
                ? "Dictation ended. Review the words in your note."
                : "PC dictation returned no words. Check your input or try a short, clear sentence.",
            );
        });
      };

      processor.port.onmessage = (event: MessageEvent<Float32Array | string>) => {
        if (cancelled || flushed) return;
        const frame = event.data;
        if (frame === "flushed") {
          flush?.();
          return;
        }
        if (!(frame instanceof Float32Array) || !frame.length) return;
        const energy = frame.reduce((sum, value) => sum + value * value, 0) / frame.length;
        const audible = energy >= 0.000036;
        if (audible) {
          lastSignal = performance.now();
          speechDetected = true;
          trailingSilence = 0;
        } else {
          trailingSilence += frame.length;
        }
        frames.push(frame);
        frameCount += frame.length;
        if (speechDetected) {
          if (frameCount >= sampleRate * 4 || trailingSilence >= sampleRate * 0.55) sendClip();
        } else if (frameCount > sampleRate * 0.28) {
          frameCount -= frames.shift()?.length ?? 0;
        }
        if (performance.now() - lastSignal >= silenceLimit) active.stop();
      };
      context.createMediaStreamSource(stream).connect(processor);
      // The processor emits silence, but connecting it keeps the audio graph running.
      processor.connect(context.destination);
      setState("listening");
      setMessage("PC dictation is listening. Words appear after a phrase or every few seconds.");
    } catch {
      if (cancelled) return;
      active.cancel();
      if (mounted.current)
        setMessage("Could not start PC dictation. Check microphone permissions and try again.");
    }
  }

  return { state, message, start, stop: () => session.current?.stop() };
}
