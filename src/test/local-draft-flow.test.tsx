import { memoryStorage } from "./memory-storage";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "@/routes/_authenticated/new";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  checkPc: vi.fn().mockResolvedValue(false),
  transcribePc: vi.fn(),
  checkPcFn: vi.fn(),
  transcribePcFn: vi.fn(),
  navigate: vi.fn(),
  invalidate: vi.fn(),
  userId: "00000000-0000-4000-8000-000000000001",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({ user: { id: mocks.userId } }),
  }),
  useNavigate: () => mocks.navigate,
  Link: ({ children }: { children: ReactNode }) => <a href="/review/example">{children}</a>,
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) =>
    fn === mocks.checkPcFn
      ? mocks.checkPc
      : fn === mocks.transcribePcFn
        ? mocks.transcribePc
        : mocks.create,
}));
vi.mock("@/lib/local-speech.functions", () => ({
  getLocalSpeechAvailability: mocks.checkPcFn,
  transcribeLocalSpeech: mocks.transcribePcFn,
}));
vi.mock("@/lib/reports.functions", () => ({ createDraftFromNote: vi.fn() }));
vi.mock("@/components/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("saves a note without an API call and keeps a failed immediate draft across a remount", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.create.mockRejectedValueOnce(new Error("Connection lost"));
  const Page = Route.options.component!;
  const page = render(<Page />);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "First fictional doctor visit." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save locally" }));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(screen.getByText("First fictional doctor visit.")).toBeInTheDocument();

  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Second fictional doctor visit." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create draft now" }));
  expect(
    await screen.findByText("Could not reach the service. Try syncing again."),
  ).toBeInTheDocument();
  expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
    data: { note: "Second fictional doctor visit.", expectedUserId: mocks.userId },
  });
  page.unmount();

  mocks.create
    .mockResolvedValueOnce({ status: "done", id: "00000000-0000-4000-8000-000000000002" })
    .mockResolvedValueOnce({ status: "done", id: "00000000-0000-4000-8000-000000000003" });
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Sync all drafts" }));
  expect(await screen.findAllByRole("link", { name: "Review generated draft" })).toHaveLength(2);
  expect(mocks.create.mock.calls[2]?.[0]).toEqual(mocks.create.mock.calls[0]?.[0]);
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("shows the expanded fictional example without replacing an in-progress note", () => {
  vi.stubGlobal("localStorage", memoryStorage());
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Note I am already writing." },
  });
  fireEvent.click(screen.getByText("Use example"));
  expect(screen.getByText(/clinic confirmed an order of 20 paid packs/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Load example into empty note" })).toBeDisabled();
  expect(screen.getByRole("textbox")).toHaveValue("Note I am already writing.");
});

it("restores Phase C dictation in Indian English and appends finalized speech to the note", () => {
  vi.stubGlobal("localStorage", memoryStorage());
  const instances: FakeSpeech[] = [];
  class FakeSpeech {
    lang = "";
    onend?: () => void;
    onresult?: (event: import("@/lib/voice-dictation").SpeechRecognitionEventLike) => void;
    start = vi.fn();
    stop = vi.fn(() => this.onend?.());
    abort = vi.fn();
    constructor() {
      instances.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", FakeSpeech);
  const Page = Route.options.component!;
  render(<Page />);
  const note = screen.getByRole("textbox", { name: "Call note" });
  fireEvent.change(note, { target: { value: "Met the doctor." } });
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  const speech = instances[0]!;
  expect(speech.lang).toBe("en-IN");
  act(() =>
    speech.onresult?.({
      resultIndex: 0,
      results: [
        { isFinal: false, 0: { transcript: "Interim words" } },
        { isFinal: true, 0: { transcript: "Requested a brochure.", confidence: 0 } },
      ],
    }),
  );
  expect(note).toHaveValue("Met the doctor. Requested a brochure.");
  fireEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
  expect(speech.stop).toHaveBeenCalledOnce();
  expect(speech.start).toHaveBeenCalledOnce();
});

it("offers the HTTPS Android page when the phone opens the HTTP test port", () => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("isSecureContext", false);
  vi.stubGlobal("location", new URL("http://10.122.158.89:8081/new"));
  const recognizer = vi.fn();
  vi.stubGlobal("SpeechRecognition", recognizer);
  const Page = Route.options.component!;
  render(<Page />);
  expect(screen.getByRole("link", { name: "Open the HTTPS test page" })).toHaveAttribute(
    "href",
    "https://10.122.158.89:8443/new",
  );
  expect(screen.queryByRole("button", { name: "Start voice input" })).toBeNull();
  expect(recognizer).not.toHaveBeenCalled();
});

it("starts fresh recognition after a browser network error and keeps manual stop available", () => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", memoryStorage());
  const sessions: FakeSpeech[] = [];
  class FakeSpeech {
    lang = "";
    onend?: () => void;
    onerror?: (event: { error: string }) => void;
    start = vi.fn();
    stop = vi.fn(() => this.onend?.());
    abort = vi.fn();
    constructor() {
      sessions.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", FakeSpeech);
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  act(() => {
    sessions[0]?.onerror?.({ error: "network" });
    vi.advanceTimersByTime(500);
  });
  expect(sessions).toHaveLength(2);
  expect(sessions[0]?.abort).toHaveBeenCalledOnce();
  expect(sessions[1]?.start).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
  act(() => vi.advanceTimersByTime(30_000));
  expect(sessions).toHaveLength(2);
  expect(sessions[1]?.stop).toHaveBeenCalledOnce();
});

it("can use an English on-device model when the browser supports it", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  const devices: OfflineSpeech[] = [];
  class OfflineSpeech {
    static available = vi
      .fn()
      .mockResolvedValueOnce("unavailable")
      .mockResolvedValueOnce("downloadable");
    static install = vi.fn().mockResolvedValue(true);
    lang = "";
    processLocally = false;
    start = vi.fn();
    abort = vi.fn();
    constructor() {
      devices.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", OfflineSpeech);
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Enable on-device speech" }));
  expect(await screen.findByText(/On-device English dictation is ready/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  expect(OfflineSpeech.install).toHaveBeenCalledWith({
    langs: ["en-US"],
    processLocally: true,
    quality: "dictation",
  });
  expect(devices[0]?.lang).toBe("en-US");
  expect(devices[0]?.processLocally).toBe(true);
  expect(devices[0]?.start).toHaveBeenCalledOnce();
});

it("keeps preliminary words on Android when the browser ends without returning a final result", () => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", memoryStorage());
  const getUserMedia = vi.fn();
  vi.stubGlobal("navigator", { userAgent: "Android", mediaDevices: { getUserMedia } });
  const sessions: MobileSpeech[] = [];
  class MobileSpeech {
    continuous = true;
    onend?: () => void;
    onresult?: (event: import("@/lib/voice-dictation").SpeechRecognitionEventLike) => void;
    start = vi.fn();
    stop = vi.fn(() => this.onend?.());
    abort = vi.fn();
    constructor() {
      sessions.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", MobileSpeech);
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  const current = sessions[0]!;
  expect(current.continuous).toBe(false);
  expect(getUserMedia).not.toHaveBeenCalled();
  act(() =>
    current.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: false, 0: { transcript: "Requested the brochure" } }],
    }),
  );
  expect(screen.getByRole("textbox", { name: "Call note" })).toHaveValue("Requested the brochure");
  act(() => {
    current.onend?.();
    vi.advanceTimersByTime(300);
  });
  expect(screen.getByRole("textbox", { name: "Call note" })).toHaveValue("Requested the brochure");
  expect(sessions[1]?.start).toHaveBeenCalledOnce();
});

it("waits for a late final result after manual stop without duplicating the preliminary words", () => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", memoryStorage());
  const sessions: DelayedSpeech[] = [];
  class DelayedSpeech {
    onresult?: (event: import("@/lib/voice-dictation").SpeechRecognitionEventLike) => void;
    onend?: () => void;
    start = vi.fn();
    abort = vi.fn();
    stop = vi.fn(() => {
      setTimeout(() => {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: "Requested the latest brochure." } }],
        });
        this.onend?.();
      }, 1200);
    });
    constructor() {
      sessions.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", DelayedSpeech);
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  act(() =>
    sessions[0]?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: false, 0: { transcript: "Requested the brochure" } }],
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
  act(() => vi.advanceTimersByTime(1200));
  expect(screen.getByRole("textbox", { name: "Call note" })).toHaveValue(
    "Requested the latest brochure.",
  );
  expect(screen.getByRole("textbox", { name: "Call note" })).not.toHaveAttribute("readonly");
});

it("passes the selected desktop microphone track to speech recognition and releases it after stopping", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("AudioContext", undefined);
  const stopTrack = vi.fn();
  const track = { kind: "audio", readyState: "live", stop: stopTrack };
  const getUserMedia = vi.fn().mockResolvedValue({
    getAudioTracks: () => [track],
    getTracks: () => [track],
  });
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/135.0.0.0",
    mediaDevices: {
      getUserMedia,
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: "audioinput", deviceId: "headset", label: "USB Headset" }]),
    },
  });
  const start = vi.fn();
  class DesktopSpeech {
    onend?: () => void;
    start = start;
    stop = vi.fn(() => this.onend?.());
    abort = vi.fn();
  }
  vi.stubGlobal("SpeechRecognition", DesktopSpeech);
  const Page = Route.options.component!;
  render(<Page />);
  const microphone = await screen.findByRole("combobox", { name: /Microphone/ });
  fireEvent.change(microphone, { target: { value: "headset" } });
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  await act(async () => {});
  expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: "headset" } } });
  expect(start).toHaveBeenCalledWith(track);
  fireEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
  expect(stopTrack).toHaveBeenCalledOnce();
});

it("writes recognized PC speech into the note before dictation stops", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("isSecureContext", true);
  const stopTrack = vi.fn();
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] });
  vi.stubGlobal("navigator", { userAgent: "FieldIQ test", mediaDevices: { getUserMedia } });
  class FakeContext {
    sampleRate = 16000;
    state = "running";
    destination = {};
    audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    createMediaStreamSource() {
      return { connect: vi.fn() };
    }
  }
  const processors: FakeWorklet[] = [];
  class FakeWorklet {
    port = {
      onmessage: null as ((event: { data: Float32Array | string }) => void) | null,
      postMessage: vi.fn(),
    };
    connect = vi.fn();
    disconnect = vi.fn();
    constructor() {
      processors.push(this);
    }
  }
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorklet);
  mocks.checkPc.mockResolvedValueOnce(true);
  mocks.transcribePc.mockResolvedValueOnce({ status: "ok", text: "Requested a brochure." });
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(await screen.findByRole("button", { name: "Start PC dictation" }));
  await screen.findByText(/PC dictation is listening/);
  const processor = processors[0]!;
  await act(async () => {
    processor.port.onmessage?.({ data: new Float32Array(2048).fill(0.1) });
    for (let i = 0; i < 5; i++) processor.port.onmessage?.({ data: new Float32Array(2048) });
  });
  expect(screen.getByRole("textbox", { name: "Call note" })).toHaveValue("Requested a brochure.");
  expect(screen.getByRole("button", { name: "Stop PC dictation" })).toBeEnabled();
  const form = mocks.transcribePc.mock.calls[0]?.[0].data as FormData;
  expect(form.get("sampleRate")).toBe("16000");
  expect(form.get("owner")).toBe(mocks.userId);
  expect(form.get("audio")).toBeInstanceOf(File);
  fireEvent.click(screen.getByRole("button", { name: "Stop PC dictation" }));
  await act(async () => processor.port.onmessage?.({ data: "flushed" }));
  expect(stopTrack).toHaveBeenCalledOnce();
});
