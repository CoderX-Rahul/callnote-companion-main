import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Mic, Sparkles, Loader2 } from "lucide-react";
import { AppShell, PageHeader } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { getLocalSpeechAvailability, transcribeLocalSpeech } from "@/lib/local-speech.functions";
import { useLocalSpeech } from "@/lib/use-local-speech";
import { createDraftFromNote } from "@/lib/reports.functions";
import {
  localDraftPrefix,
  localDraftStore,
  newLocalDraft,
  syncLocalDrafts,
  type LocalDraft,
} from "@/lib/local-drafts";
import {
  appendTranscript,
  createSpeechRecognition,
  createMicrophoneMeter,
  microphoneConstraints,
  supportsSpeechInputTrack,
  latestInterimTranscript,
  type SpeechRecognitionConstructor,
  type SpeechRecognitionEnvironment,
  type SpeechRecognitionLike,
} from "@/lib/voice-dictation";

export const Route = createFileRoute("/_authenticated/new")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "New call report — FieldIQ Pharma" },
      {
        name: "description",
        content: "Describe your doctor visit and let AI draft the call report.",
      },
      { property: "og:title", content: "New call report — FieldIQ Pharma" },
      {
        property: "og:description",
        content: "Describe your doctor visit and let AI draft the call report.",
      },
    ],
  }),
  component: NewCallRoute,
});

const EXAMPLE = `Visit: Today at 11:15 AM, I met Dr. Sharma at Heartline Clinic.
Purpose and products: Discussed Cardiovex 10 mg and shared the latest product brochure.
Feedback and questions: Dr. Sharma asked for a comparison with Glucorin XR and said price was a concern. No switch was agreed.
Samples and materials: Handed over two Cardiovex sample packs. Dr. Sharma requested the latest product summary by email.
Order: The clinic confirmed an order of 20 paid packs of Cardiovex with the 10+1 offer. The clinic only discussed 10 packs of Glucorin XR and did not confirm an order.
Follow-up: I agreed to email the product summary tomorrow and call next Friday. No further commitment was made.`;

function detachRecognitionHandlers(recognition: SpeechRecognitionLike) {
  try {
    recognition.onstart = null;
    recognition.onaudiostart = null;
    recognition.onspeechstart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  } catch {
    // Some browser implementations can reject handler changes while shutting down.
  }
}

function NewCallRoute() {
  const { user } = Route.useRouteContext();
  return <NewCall key={user.id} userId={user.id} />;
}

function NewCall({ userId }: { userId: string }) {
  const [note, setNote] = useState("");
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const [voiceNeedsHttps, setVoiceNeedsHttps] = useState(false);
  const [secureVoiceUrl, setSecureVoiceUrl] = useState<string>();
  const [canRouteMicrophone, setCanRouteMicrophone] = useState(false);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [microphoneId, setMicrophoneId] = useState("");
  const captureRelease = useRef<(() => void) | undefined>(undefined);
  const captureRequest = useRef(0);
  const dictationTrack = useRef<MediaStreamTrack | undefined>(undefined);
  const heardMicrophone = useRef(false);
  const [checkingMicrophone, setCheckingMicrophone] = useState(false);
  const [preparingOfflineSpeech, setPreparingOfflineSpeech] = useState(false);
  const [offlineLocale, setOfflineLocale] = useState<string>();
  const [canUseOfflineSpeech, setCanUseOfflineSpeech] = useState(false);
  const voiceConstructor = useRef<SpeechRecognitionConstructor>(undefined);
  const [voiceSupportChecked, setVoiceSupportChecked] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [voicePreview, setVoicePreview] = useState("");
  const [voiceMessage, setVoiceMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<LocalDraft[]>([]);
  const [activeDraft, setActiveDraft] = useState<string>();
  const [notice, setNotice] = useState("");
  const [storageError, setStorageError] = useState(false);
  const prefix = localDraftPrefix(userId);
  const noteRef = useRef(note);
  const copiedDraft = useRef<string | undefined>(undefined);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const preparedRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const dictationRequestedRef = useRef(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const restartTimer = useRef<number | undefined>(undefined);
  const provisionalSpeech = useRef("");
  const heardSpeech = useRef(false);
  const receivedWords = useRef(false);
  const stopReason = useRef("");
  const stopTimer = useRef<number | undefined>(undefined);
  const mountedRef = useRef(false);
  const pending = useRef(false);
  const [pcSpeechAvailable, setPcSpeechAvailable] = useState(false);
  const checkPcSpeech = useServerFn(getLocalSpeechAvailability);
  const transcribeSpeech = useServerFn(transcribeLocalSpeech);
  const pcSpeech = useLocalSpeech(
    async (frames, sampleRate) => {
      const data = new FormData();
      data.set(
        "audio",
        new Blob([frames.buffer as ArrayBuffer], { type: "application/octet-stream" }),
        "speech.pcm",
      );
      data.set("sampleRate", String(sampleRate));
      data.set("owner", userId);
      const result = await transcribeSpeech({ data });
      if (result.status !== "ok") throw new Error("PC transcription unavailable.");
      return result.text;
    },
    (text) => {
      const updated = appendTranscript(noteRef.current, text).slice(0, 5000);
      noteRef.current = updated;
      setNote(updated);
    },
  );
  const pcSpeechActive = pcSpeech.state !== "idle";
  const create = useServerFn(createDraftFromNote);
  const nav = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    mountedRef.current = true;
    if (window.isSecureContext === false) {
      setVoiceNeedsHttps(true);
      if (
        import.meta.env.DEV &&
        window.location.port === "8081" &&
        /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(window.location.hostname)
      ) {
        setSecureVoiceUrl(`https://${window.location.hostname}:8443/new`);
      }
    } else {
      const prepared = createSpeechRecognition(window as unknown as SpeechRecognitionEnvironment);
      if (prepared) {
        preparedRecognitionRef.current = prepared;
        const constructor = prepared.constructor as SpeechRecognitionConstructor;
        voiceConstructor.current = constructor;
        setCanUseOfflineSpeech(
          "processLocally" in prepared && !!constructor.available && !!constructor.install,
        );
        setVoiceAvailable(true);
      }
    }
    setVoiceSupportChecked(true);
    if (window.isSecureContext !== false && supportsSpeechInputTrack(navigator.userAgent)) {
      setCanRouteMicrophone(true);
      void refreshMicrophones();
    }
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshMicrophones);
    return () => {
      mountedRef.current = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshMicrophones);
      captureRelease.current?.();
      captureRelease.current = undefined;
      dictationTrack.current = undefined;
      dictationRequestedRef.current = false;
      window.clearTimeout(idleTimer.current);
      window.clearTimeout(restartTimer.current);
      window.clearTimeout(stopTimer.current);
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      const prepared = preparedRecognitionRef.current;
      preparedRecognitionRef.current = null;
      for (const instance of [recognition, prepared]) {
        if (!instance) continue;
        detachRecognitionHandlers(instance);
        try {
          instance.abort();
        } catch {
          // The browser may already have ended or disposed of this recognition session.
        }
      }
    };
  }, []);

  useEffect(() => {
    if (
      window.isSecureContext === false ||
      typeof AudioWorkletNode !== "function" ||
      typeof navigator.mediaDevices?.getUserMedia !== "function"
    )
      return;
    let mounted = true;
    void checkPcSpeech()
      .then((available) => {
        if (mounted) setPcSpeechAvailable(available === true);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [checkPcSpeech]);

  function commitProvisionalSpeech() {
    const text = provisionalSpeech.current;
    provisionalSpeech.current = "";
    setVoicePreview("");
    if (!text) return;
    const updated = appendTranscript(noteRef.current, text).slice(0, 5000);
    noteRef.current = updated;
    setNote(updated);
  }

  function finishStoppedVoice() {
    finishVoice(
      receivedWords.current
        ? stopReason.current
        : heardSpeech.current || heardMicrophone.current
          ? "Speech was detected, but the browser returned no text. Try on-device speech if available."
          : "No speech was detected. Check that the microphone is selected and unmuted.",
    );
  }

  function finishVoice(message: string) {
    captureRequest.current++;
    commitProvisionalSpeech();
    dictationRequestedRef.current = false;
    window.clearTimeout(idleTimer.current);
    window.clearTimeout(restartTimer.current);
    window.clearTimeout(stopTimer.current);
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      detachRecognitionHandlers(recognition);
      try {
        recognition.abort();
      } catch {
        // A browser may already have ended the session.
      }
    }
    captureRelease.current?.();
    captureRelease.current = undefined;
    dictationTrack.current = undefined;
    setVoiceActive(false);
    setVoiceMessage(message);
  }

  function stopVoiceInput(reason: string) {
    if (!dictationRequestedRef.current) return;
    dictationRequestedRef.current = false;
    stopReason.current = reason;
    window.clearTimeout(idleTimer.current);
    window.clearTimeout(restartTimer.current);
    const recognition = recognitionRef.current;
    if (!recognition) {
      finishStoppedVoice();
      return;
    }
    setVoiceMessage("Finishing voice input...");
    stopTimer.current = window.setTimeout(finishStoppedVoice, 2000);
    try {
      recognition.stop();
    } catch {
      finishStoppedVoice();
    }
  }

  async function toggleVoiceInput() {
    if (voiceActive) {
      stopVoiceInput("Voice input stopped. Review the note before saving.");
      return;
    }
    provisionalSpeech.current = "";
    receivedWords.current = false;
    heardSpeech.current = false;
    heardMicrophone.current = false;
    setVoicePreview("");

    let locale = offlineLocale ?? "en-IN";
    let serviceRetries = 0;
    function resetSilenceTimer() {
      window.clearTimeout(idleTimer.current);
      idleTimer.current = window.setTimeout(() => {
        stopVoiceInput("Voice input stopped after 30 seconds without new words.");
      }, 30_000);
    }

    function startCycle() {
      if (!mountedRef.current || !dictationRequestedRef.current) return;
      const instance =
        preparedRecognitionRef.current ??
        createSpeechRecognition(window as unknown as SpeechRecognitionEnvironment);
      preparedRecognitionRef.current = null;
      if (!instance) {
        finishVoice("This browser could not start speech recognition.");
        return;
      }
      recognitionRef.current = instance;
      instance.lang = locale;
      if (offlineLocale) instance.processLocally = true;
      instance.interimResults = true;
      // Use short recognition cycles on phones and let onend open the next cycle.
      instance.continuous = !/Android|iPhone|iPad/i.test(navigator.userAgent);
      instance.maxAlternatives = 1;
      instance.onstart = () => {
        if (recognitionRef.current === instance && dictationRequestedRef.current) {
          setVoiceMessage("Listening. Tap Stop voice input when finished.");
        }
      };
      instance.onaudiostart = () => {
        if (recognitionRef.current === instance && dictationRequestedRef.current) {
          setVoiceMessage("Microphone is active. Speak when ready.");
        }
      };
      instance.onspeechstart = () => {
        if (recognitionRef.current === instance && dictationRequestedRef.current) {
          heardSpeech.current = true;
          setVoiceMessage("Speech detected. Waiting for words...");
        }
      };
      instance.onresult = (event) => {
        if (!mountedRef.current || recognitionRef.current !== instance) return;
        let updated = noteRef.current;
        const interim = latestInterimTranscript(event.results);
        let hasFinalWords = false;
        for (let index = event.resultIndex; index < event.results.length; index++) {
          const result = event.results[index];
          if (!result) continue;
          const words = result[0]?.transcript.trim();
          if (!words) continue;
          if (!result.isFinal) continue;
          hasFinalWords = true;
          updated = appendTranscript(updated, words).slice(0, 5000);
        }
        if (
          dictationRequestedRef.current &&
          (hasFinalWords || (interim && interim !== provisionalSpeech.current))
        ) {
          resetSilenceTimer();
          serviceRetries = 0;
          setVoiceMessage(
            updated.length === 5000
              ? "The note reached 5,000 characters. Shorten it before adding more."
              : "Listening. Tap Stop voice input when finished.",
          );
        }
        if (hasFinalWords || interim) receivedWords.current = true;
        provisionalSpeech.current = interim;
        setVoicePreview(interim);
        if (updated !== noteRef.current) {
          noteRef.current = updated;
          setNote(updated);
        }
      };

      function restart(delay: number) {
        commitProvisionalSpeech();
        recognitionRef.current = null;
        detachRecognitionHandlers(instance!);
        try {
          instance!.abort();
        } catch {
          /* Browser may already have ended recognition. */
        }
        restartTimer.current = window.setTimeout(startCycle, delay);
      }

      instance.onend = () => {
        if (recognitionRef.current !== instance) return;
        if (dictationRequestedRef.current) restart(300);
        else finishStoppedVoice();
      };
      instance.onerror = ({ error }) => {
        if (recognitionRef.current !== instance) return;
        if (!dictationRequestedRef.current) {
          finishStoppedVoice();
          return;
        }
        if (error === "no-speech") return; // The end event restarts recognition inside the silence window.
        if (!offlineLocale && error === "language-not-supported" && locale === "en-IN") {
          locale = "en-US";
          setVoiceMessage("Switching to another English speech model...");
          restart(350);
          return;
        }
        if ((error === "network" || error === "aborted") && serviceRetries < 2) {
          serviceRetries++;
          setVoiceMessage("Reconnecting to the browser speech service...");
          restart(serviceRetries * 500);
          return;
        }
        const message =
          error === "not-allowed"
            ? "Microphone permission is blocked. Allow it in this site's permissions and in the browser app's device settings."
            : error === "audio-capture"
              ? "The browser could not read the microphone. Check the selected input device."
              : error === "service-not-allowed" || error === "network"
                ? "The browser speech service could not start. Try Test microphone to check whether audio access works."
                : error === "language-not-supported"
                  ? "The browser does not support either English dictation model."
                  : "The browser interrupted dictation. Start voice input again.";
        finishVoice(message);
      };

      try {
        const track = dictationTrack.current;
        if (!track) {
          instance.start();
          return;
        }
        if (track.readyState !== "live") {
          finishVoice("The selected microphone disconnected. Choose an input and try again.");
          return;
        }
        try {
          instance.start(track);
        } catch (error) {
          const unsupported =
            error instanceof TypeError ||
            (error instanceof DOMException && error.name === "NotSupportedError");
          if (!unsupported) throw error;
          if (microphoneId) {
            finishVoice(
              "This browser cannot use an explicitly selected microphone for speech. Choose Browser default.",
            );
            return;
          }
          captureRelease.current?.();
          captureRelease.current = undefined;
          dictationTrack.current = undefined;
          instance.start();
        }
      } catch (error) {
        finishVoice(
          error instanceof DOMException && error.name === "NotAllowedError"
            ? "Microphone permission is blocked. Allow it in this site's permissions."
            : "The browser could not start speech recognition. Try Start voice input again.",
        );
      }
    }

    dictationRequestedRef.current = true;
    setVoiceActive(true);
    setVoiceMessage("Starting voice input...");
    const request = ++captureRequest.current;
    if (canRouteMicrophone && navigator.mediaDevices?.getUserMedia) {
      let stream: MediaStream | undefined;
      let audio: AudioContext | undefined;
      let timer: number | undefined;
      const release = () => {
        window.clearInterval(timer);
        stream?.getTracks().forEach((track) => track.stop());
        if (audio && audio.state !== "closed") void audio.close().catch(() => {});
      };
      if (typeof AudioContext === "function") {
        try {
          audio = new AudioContext();
          void audio.resume().catch(() => {});
        } catch {
          /* Capture can continue without the level meter. */
        }
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia(microphoneConstraints(microphoneId));
        if (
          !mountedRef.current ||
          !dictationRequestedRef.current ||
          request !== captureRequest.current
        ) {
          release();
          return;
        }
        const [track] = stream.getAudioTracks();
        if (!track || track.readyState !== "live") {
          release();
          finishVoice("The selected microphone did not provide an active audio track.");
          return;
        }
        captureRelease.current = release;
        dictationTrack.current = track;
        void refreshMicrophones();
        if (audio) {
          const detectSound = createMicrophoneMeter(audio, stream);
          timer = window.setInterval(() => {
            if (audio?.state !== "running" || heardMicrophone.current || !detectSound()) return;
            heardMicrophone.current = true;
            if (dictationRequestedRef.current && !receivedWords.current) {
              setVoiceMessage("Sound is reaching the microphone. Waiting for speech-to-text...");
            }
          }, 125);
        }
      } catch (error) {
        if (captureRelease.current !== release) release();
        if (
          !mountedRef.current ||
          !dictationRequestedRef.current ||
          request !== captureRequest.current
        )
          return;
        const message =
          error instanceof DOMException && error.name === "NotAllowedError"
            ? "Microphone access is blocked. Allow it in this site's permissions."
            : "The selected microphone could not be opened. Try Browser default or choose another input.";
        finishVoice(message);
        return;
      }
    }
    resetSilenceTimer();
    startCycle();
  }

  async function refreshMicrophones() {
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices?.();
      if (mountedRef.current && devices) {
        const inputs = devices.filter(
          (device) =>
            device.kind === "audioinput" && device.deviceId && device.deviceId !== "default",
        );
        setMicrophones(inputs);
        setMicrophoneId((current) =>
          inputs.some((device) => device.deviceId === current) ? current : "",
        );
      }
    } catch {
      /* The browser default remains available. */
    }
  }

  async function testMicrophone() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceMessage(
        "Microphone testing requires a secure page and a browser with microphone access.",
      );
      return;
    }
    setCheckingMicrophone(true);
    setVoiceMessage("Waiting for microphone access...");
    let stream: MediaStream | undefined;
    let audio: AudioContext | undefined;
    try {
      if (typeof AudioContext === "function") {
        try {
          audio = new AudioContext();
          void audio.resume().catch(() => {});
        } catch {
          // Access can still be tested without Web Audio.
        }
      }
      stream = await navigator.mediaDevices.getUserMedia(microphoneConstraints(microphoneId));
      if (!mountedRef.current) return;
      void refreshMicrophones();
      const hasAudio = stream.getAudioTracks().some((track) => track.readyState === "live");
      if (!hasAudio) {
        setVoiceMessage("The browser did not find an active microphone.");
      } else if (audio?.state === "running") {
        setVoiceMessage("Speak now. Checking if sound is reaching the microphone...");
        const detectSound = createMicrophoneMeter(audio, stream);
        let detected = false;
        for (let sample = 0; sample < 24 && !detected && mountedRef.current; sample++) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 125));
          detected = detectSound();
        }
        if (mountedRef.current) {
          setVoiceMessage(
            detected
              ? "Sound reached the microphone. Start voice input to check speech-to-text."
              : "The microphone opened but picked up no sound. Unmute it or check the selected input device.",
          );
        }
      } else {
        setVoiceMessage("Microphone access works. Start voice input to check speech-to-text.");
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setVoiceMessage(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Microphone permission is blocked. Allow it in this site's permissions and in the browser app's device settings."
          : "The browser could not open the microphone. Check which input device is selected.",
      );
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
      if (audio && audio.state !== "closed") void audio.close().catch(() => {});
      if (mountedRef.current) setCheckingMicrophone(false);
    }
  }

  async function enableOfflineSpeech() {
    if (offlineLocale) {
      setOfflineLocale(undefined);
      setVoiceMessage("Browser speech service selected.");
      return;
    }
    const constructor = voiceConstructor.current;
    if (!constructor?.available || !constructor.install) return;
    setPreparingOfflineSpeech(true);
    setVoiceMessage("Checking on-device English speech...");
    try {
      for (const candidate of ["en-IN", "en-US"]) {
        const options = { langs: [candidate], processLocally: true, quality: "dictation" } as const;
        const status = await constructor.available(options);
        if (!mountedRef.current) return;
        if (status === "unavailable") continue;
        if (status !== "available" && !(await constructor.install(options))) continue;
        if (!mountedRef.current) return;
        setOfflineLocale(candidate);
        setVoiceMessage("On-device English dictation is ready. Tap Start voice input.");
        return;
      }
      if (mountedRef.current)
        setVoiceMessage("On-device English dictation is unavailable in this browser.");
    } catch {
      if (mountedRef.current) setVoiceMessage("The browser could not prepare on-device dictation.");
    } finally {
      if (mountedRef.current) setPreparingOfflineSpeech(false);
    }
  }

  useEffect(() => {
    const refresh = () => {
      try {
        setDrafts(localDraftStore(window.localStorage, prefix).list());
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    };
    refresh();
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(prefix)) refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [prefix]);

  function saveLocally() {
    if (pending.current || noteRef.current.trim().length < 10 || noteRef.current.length > 5000)
      return;
    try {
      const store = localDraftStore(window.localStorage, prefix);
      const source = copiedDraft.current ? store.get(copiedDraft.current) : undefined;
      if (source?.status === "review") {
        setNotice("That note has already been processed. Open its review below.");
        return;
      }
      const draft =
        source?.status === "queued" && source.note === noteRef.current
          ? source
          : newLocalDraft(noteRef.current, store.list().at(-1)?.createdAt);
      store.put(draft);
      copiedDraft.current = undefined;
      noteRef.current = "";
      setNote("");
      setNotice("Draft saved on this device.");
      setDrafts(store.list());
      setStorageError(false);
      return draft.id;
    } catch {
      setStorageError(true);
      return undefined;
    }
  }

  async function sync(only?: string, openReview = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    try {
      const store = localDraftStore(window.localStorage, prefix);
      const run = () =>
        syncLocalDrafts({
          store,
          only,
          shouldContinue: () => mountedRef.current,
          onProgress: setActiveDraft,
          send: (draft) =>
            create({
              data: { note: draft.note, clientDraftId: draft.id, expectedUserId: userId },
            }),
        });
      const result = navigator.locks
        ? await navigator.locks.request(prefix, { ifAvailable: true }, (lock) =>
            lock ? run() : null,
          )
        : await run();
      if (!mountedRef.current) return;
      setStorageError(false);
      setDrafts(store.list());
      if (!result) {
        setNotice("Drafts are already syncing in another tab.");
        return;
      }
      if (result.ready) void qc.invalidateQueries();
      if (openReview && result.reportId) {
        await nav({ to: "/review/$id", params: { id: result.reportId } });
        return;
      }
      const messages = [
        result.ready ? `${result.ready} ready for review.` : "",
        result.needsAttention ? `${result.needsAttention} need attention.` : "",
        result.paused ? "Sync paused. Remaining notes are saved here." : "",
      ].filter(Boolean);
      setNotice(messages.join(" "));
    } catch {
      if (mountedRef.current) setStorageError(true);
    } finally {
      pending.current = false;
      if (mountedRef.current) {
        setActiveDraft(undefined);
        setBusy(false);
      }
    }
  }

  function discard(draft: LocalDraft) {
    if (!window.confirm("Remove this draft from this device?")) return;
    try {
      const store = localDraftStore(window.localStorage, prefix);
      store.remove(draft.id);
      setDrafts(store.list());
    } catch {
      setStorageError(true);
    }
  }

  return (
    <AppShell>
      <PageHeader
        title="New call report"
        subtitle="Describe the visit in your own words. No patient details."
      />
      <textarea
        aria-label="Call note"
        value={voicePreview ? appendTranscript(note, voicePreview).slice(0, 5000) : note}
        readOnly={!!voicePreview}
        onChange={(e) => {
          noteRef.current = e.target.value;
          setNote(e.target.value);
        }}
        rows={9}
        maxLength={5000}
        disabled={busy}
        placeholder="Who you met, when, products discussed, feedback and next steps"
        className="w-full rounded-2xl border bg-card p-4 text-base shadow-card outline-none focus:ring-2 focus:ring-ring"
      />
      {voiceAvailable && canRouteMicrophone && microphones.length > 0 && (
        <label className="mt-3 block text-sm">
          Microphone
          <select
            className="ml-2 rounded-lg border bg-card p-2"
            value={microphoneId}
            disabled={busy || voiceActive || pcSpeechActive || checkingMicrophone}
            onChange={(event) => setMicrophoneId(event.target.value)}
          >
            <option value="">Browser default</option>
            {microphones.map((device, index) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label || `Microphone ${index + 1}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {voiceAvailable && (
          <Button
            variant="outline"
            className="h-14 rounded-2xl text-base"
            disabled={busy || pcSpeechActive || checkingMicrophone || preparingOfflineSpeech}
            aria-pressed={voiceActive}
            onClick={() => void toggleVoiceInput()}
          >
            <Mic className="h-5 w-5" /> {voiceActive ? "Stop voice input" : "Start voice input"}
          </Button>
        )}
        {voiceAvailable && (
          <Button
            variant="ghost"
            size="sm"
            disabled={
              busy || voiceActive || pcSpeechActive || checkingMicrophone || preparingOfflineSpeech
            }
            onClick={() => void testMicrophone()}
          >
            {checkingMicrophone ? "Checking microphone..." : "Test microphone"}
          </Button>
        )}
        {canUseOfflineSpeech && (
          <Button
            variant="ghost"
            size="sm"
            disabled={
              busy || voiceActive || pcSpeechActive || checkingMicrophone || preparingOfflineSpeech
            }
            onClick={() => void enableOfflineSpeech()}
          >
            {offlineLocale ? "Use browser speech service" : "Enable on-device speech"}
          </Button>
        )}
      </div>
      {pcSpeechAvailable && (
        <div className="mt-3 rounded-xl border bg-card p-3">
          <Button
            variant="outline"
            disabled={
              busy ||
              voiceActive ||
              checkingMicrophone ||
              preparingOfflineSpeech ||
              pcSpeech.state === "finishing"
            }
            onClick={() => (pcSpeechActive ? pcSpeech.stop() : void pcSpeech.start(microphoneId))}
          >
            {pcSpeechActive
              ? pcSpeech.state === "finishing"
                ? "Finishing PC dictation..."
                : "Stop PC dictation"
              : "Start PC dictation"}
          </Button>
          <p className="mt-2 text-xs text-muted-foreground">
            Uses English speech recognition on the PC running FieldIQ. Short audio clips go to that
            PC for transcription.
          </p>
          {pcSpeech.message && (
            <p role="status" className="mt-2 text-sm">
              {pcSpeech.message}
            </p>
          )}
        </div>
      )}
      <details className="mt-3 rounded-xl border bg-card p-3">
        <summary className="cursor-pointer text-sm font-semibold">Use example</summary>
        <p className="mt-2 text-xs text-muted-foreground">
          This fictional example shows what you can include. Leave out anything you did not discuss
          or confirm.
        </p>
        <p className="mt-2 whitespace-pre-wrap text-sm">{EXAMPLE}</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={busy || voiceActive || pcSpeechActive || note.length > 0}
          onClick={() => {
            copiedDraft.current = undefined;
            noteRef.current = EXAMPLE;
            setNote(EXAMPLE);
          }}
        >
          Load example into empty note
        </Button>
      </details>
      {voiceAvailable && (
        <>
          <p className="mt-3 rounded-xl border bg-card p-3 text-xs text-muted-foreground">
            Browser dictation may send audio to the browser vendor’s speech service. Microphone
            access requires HTTPS or localhost; it will not work at http://192.168.x.x.
          </p>
          {voiceMessage && (
            <p role="status" className="mt-2 text-sm text-muted-foreground">
              {voiceMessage}
            </p>
          )}
        </>
      )}
      {voiceSupportChecked && !voiceAvailable && (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {voiceNeedsHttps ? (
            <>
              This HTTP address cannot use the microphone.
              {secureVoiceUrl && (
                <>
                  {" "}
                  <a href={secureVoiceUrl} className="font-semibold text-primary underline">
                    Open the HTTPS test page
                  </a>
                  .
                </>
              )}
            </>
          ) : (
            "Voice dictation is not available in this browser. You can type your note instead."
          )}
        </p>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Button
          variant="outline"
          className="min-h-12"
          disabled={busy || voiceActive || pcSpeechActive || note.trim().length < 10}
          onClick={saveLocally}
        >
          Save locally
        </Button>
        <Button
          className="min-h-12"
          disabled={busy || voiceActive || pcSpeechActive || note.trim().length < 10}
          onClick={() => {
            const id = saveLocally();
            if (id) void sync(id, true);
          }}
        >
          <Sparkles className="h-5 w-5" /> Create draft now
        </Button>
      </div>
      <section className="mt-5 rounded-2xl border bg-card p-4" aria-labelledby="local-drafts-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="local-drafts-title" className="text-lg font-semibold">
            My local drafts
          </h2>
          <Button
            disabled={
              busy ||
              voiceActive ||
              pcSpeechActive ||
              !drafts.some((draft) => draft.status === "queued")
            }
            onClick={() => void sync()}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}{" "}
            {busy ? "Syncing..." : "Sync all drafts"}
          </Button>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          Saved notes stay in this browser until processed. Use a trusted device. Check each
          generated report and approve it to finish.
        </p>
        {notice && (
          <p role="status" className="mt-2 text-sm">
            {notice}
          </p>
        )}
        {storageError && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            This browser could not access local draft storage. Check browser storage before trying
            again.
          </p>
        )}
        {drafts.length === 0 && !storageError && (
          <p className="mt-3 text-sm text-muted-foreground">No saved drafts.</p>
        )}
        <ul className="mt-3 space-y-2">
          {drafts.map((draft) => (
            <li key={draft.id} className="rounded-xl border p-3">
              <p className="text-xs text-muted-foreground">
                {new Date(draft.createdAt).toLocaleString()}
              </p>
              {draft.status === "review" ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <Link
                    to="/review/$id"
                    params={{ id: draft.reportId }}
                    className="text-sm font-semibold text-primary underline"
                  >
                    Review generated draft
                  </Link>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => discard(draft)}>
                    Clear from list
                  </Button>
                </div>
              ) : (
                <>
                  <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-sm">
                    {draft.note}
                  </p>
                  {activeDraft === draft.id ? (
                    <p role="status" className="mt-1 text-sm">
                      Processing this draft...
                    </p>
                  ) : (
                    draft.message && (
                      <p className="mt-1 text-sm text-destructive">{draft.message}</p>
                    )
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void sync(draft.id)}
                    >
                      Sync draft
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || voiceActive || pcSpeechActive || note.length > 0}
                      onClick={() => {
                        copiedDraft.current = draft.id;
                        noteRef.current = draft.note;
                        setNote(draft.note);
                        setNotice("Note copied to the editor. The original is still saved.");
                      }}
                    >
                      Copy to editor
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => discard(draft)}
                    >
                      Discard
                    </Button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>
      <p className="mt-3 text-center text-xs text-muted-foreground">
        AI only uses what you wrote. Anything missing is marked unknown for you to confirm.
      </p>
    </AppShell>
  );
}
