import { memoryStorage } from "./memory-storage";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "@/routes/_authenticated/new";
import { getVoiceIntelligenceAvailability, transcribeVoiceClip } from "@/lib/voice-intelligence.functions";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  onlineAvailability: vi.fn(async () => false),
  transcribe: vi.fn(),
  navigate: vi.fn(),
  invalidate: vi.fn(),
  router: { subscribe: () => () => {} },
  userId: "00000000-0000-4000-8000-000000000001",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({ user: { id: mocks.userId } }),
  }),
  useNavigate: () => mocks.navigate,
  useRouter: () => mocks.router,
  Link: ({ children }: { children: ReactNode }) => <a href="/review/example">{children}</a>,
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) =>
      fn === getVoiceIntelligenceAvailability ? mocks.onlineAvailability :
      fn === transcribeVoiceClip ? mocks.transcribe : mocks.create,
}));
vi.mock("@/lib/voice-intelligence.functions", () => ({
  getVoiceIntelligenceAvailability: vi.fn(),
  transcribeVoiceClip: vi.fn(),
}));
vi.mock("@/lib/reports.functions", () => ({ createDraftFromNote: vi.fn() }));
vi.mock("@/components/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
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

it("loads the complete example as editable text without syncing", () => {
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.create.mockClear();
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(screen.getByText("Use example"));
  fireEvent.click(screen.getByRole("button", { name: "Load example into empty note" }));
  const note = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Call note" });
  expect(note.value).toContain("Dr. Anita Sharma");
  expect(note.value).toContain("Doctor commitment and outcome");
  expect(note.value).toContain("10+1 offer");
  expect(note.value).toContain("5% discount");
  expect(note.value.length).toBeLessThanOrEqual(note.maxLength);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("syncs ten queued notes as distinct drafts and keeps their review links", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.create.mockReset().mockImplementation(async ({ data }) => ({
    status: "done",
    id: data.clientDraftId,
  }));
  const Page = Route.options.component!;
  render(<Page />);
  const notes = Array.from({ length: 10 }, (_, i) => `Fictional clinic call number ${i + 1}.`);
  for (const note of notes) {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: note } });
    fireEvent.click(screen.getByRole("button", { name: "Save locally" }));
  }
  expect(mocks.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sync all drafts" }));
  const links = await screen.findAllByRole("link", { name: "Review generated draft" });
  expect(links).toHaveLength(10);
  expect(mocks.create.mock.calls.map(([{ data }]) => data.note)).toEqual(notes);
  expect(new Set(mocks.create.mock.calls.map(([{ data }]) => data.clientDraftId)).size).toBe(10);
});

it("transcribes an explicit upload, preserves the source, and sends only the reviewed note for draft creation", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("isSecureContext", true);
  const stopped = vi.fn();
  const track = { stop: stopped, addEventListener: vi.fn() };
  const microphone = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
  vi.stubGlobal("navigator", { onLine: true, mediaDevices: { getUserMedia: microphone } });
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported = () => true;
    state = "inactive";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(["mock recording"]) });
        this.onstop?.();
      });
    }
  });
  mocks.onlineAvailability.mockResolvedValueOnce(true);
  mocks.transcribe.mockRejectedValueOnce(new Error("interrupted"));
  mocks.transcribe.mockResolvedValueOnce({ ok: true, transcript: "Discussed Cardiovex and PTR.", originalTranscript: "Doctor ne Cardiovex ka PTR poochha." });
  mocks.create.mockResolvedValueOnce({
    status: "done",
    id: "00000000-0000-4000-8000-000000000002",
  });

  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(await screen.findByRole("button", { name: "Dictate with Sarvam" }));
  expect(screen.queryByRole("combobox", { name: "Language" })).not.toBeInTheDocument();
  expect(microphone).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  const send = await screen.findByRole("button", { name: "Send to Sarvam" });
  expect(stopped).toHaveBeenCalled();
  expect(mocks.transcribe).not.toHaveBeenCalled();
  fireEvent.click(send);
  await screen.findByText(/connection was interrupted/i);
  fireEvent.click(screen.getByRole("button", { name: "Send to Sarvam" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Review English text" }), {
    target: { value: "Discussed Cardiovex 10 mg and confirmed PTR." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Use this note" }));
  expect(mocks.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /create draft now/i }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
  expect(mocks.create.mock.calls[0]?.[0].data).toMatchObject({
    note: "Discussed Cardiovex 10 mg and confirmed PTR.",
    originalVoiceTranscript: "Doctor ne Cardiovex ka PTR poochha.",
    expectedUserId: mocks.userId,
  });
});

it("handles denied speech microphone access and leaves the note editable", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", {
    onLine: true,
    mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError")) },
  });
  vi.stubGlobal("MediaRecorder", class { static isTypeSupported = () => true; });
  mocks.onlineAvailability.mockResolvedValueOnce(true);
  const Page = Route.options.component!;
  render(<Page />);
  fireEvent.click(await screen.findByRole("button", { name: "Dictate with Sarvam" }));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await screen.findByText(/microphone permission was denied/i);
  const note = screen.getByRole("textbox", { name: "Call note" });
  fireEvent.change(note, { target: { value: "Typed field observation" } });
  expect(note).toHaveValue("Typed field observation");
  expect(mocks.transcribe).not.toHaveBeenCalled();
});
