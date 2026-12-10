import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignIn } from "@/routes/auth";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  verify: vi.fn(),
  getSession: vi.fn(),
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  verifyOtp: vi.fn(),
  getUser: vi.fn(),
  updateUser: vi.fn(),
  resetPasswordForEmail: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  useNavigate: () => mocks.navigate,
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => mocks.verify,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: mocks.getSession,
      signInWithPassword: mocks.signInWithPassword,
      signOut: mocks.signOut,
      verifyOtp: mocks.verifyOtp,
      getUser: mocks.getUser,
      updateUser: mocks.updateUser,
      resetPasswordForEmail: mocks.resetPasswordForEmail,
    },
  },
}));

vi.mock("@/lib/reports.functions", () => ({ getMasterData: vi.fn() }));

function setHostname(hostname: string, search = "") {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: new URL(`http://${hostname}/auth${search}`),
  });
}

describe("local developer sign-in", () => {
  beforeEach(() => {
    vi.stubEnv("DEV", true);
    setHostname("localhost");
    mocks.navigate.mockReset();
    mocks.verify.mockReset().mockResolvedValue({});
    mocks.getSession.mockReset().mockResolvedValue({ data: { session: null } });
    mocks.signInWithPassword.mockReset().mockResolvedValue({ error: null });
    mocks.signOut.mockReset();
    mocks.verifyOtp.mockReset();
    mocks.getUser.mockReset();
    mocks.updateUser.mockReset();
    mocks.resetPasswordForEmail.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("renders on localhost in development", async () => {
    render(<SignIn />);
    expect(await screen.findByRole("heading", { name: "Developer sign-in" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in with Lovable" })).not.toBeInTheDocument();
  });

  it.each(["10.122.158.89", "192.168.1.20", "172.16.0.45"])(
    "shows developer sign-in on private LAN address %s",
    async (host) => {
      setHostname(host);
      render(<SignIn />);
      expect(await screen.findByRole("heading", { name: "Developer sign-in" })).toBeInTheDocument();
    },
  );

  it("does not render when DEV is false", async () => {
    vi.stubEnv("DEV", false);
    setHostname("192.168.1.20");
    render(<SignIn />);
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Developer sign-in" })).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("does not render on a non-local hostname", async () => {
    setHostname("fieldiq.example");
    render(<SignIn />);
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Developer sign-in" })).not.toBeInTheDocument(),
    );
  });

  it("signs in with the typed credentials, verifies the profile, then navigates home", async () => {
    render(<SignIn />);
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: "mr@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in locally" }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/", replace: true }));
    expect(mocks.signInWithPassword).toHaveBeenCalledWith({
      email: "mr@example.test",
      password: "test-password",
    });
    expect(mocks.verify).toHaveBeenCalledTimes(1);
  });

  it("shows a development error after failed sign-in and does not verify or navigate", async () => {
    mocks.signInWithPassword.mockResolvedValue({ error: new Error("Email provider is disabled") });
    render(<SignIn />);
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: "mr@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in locally" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in could not be completed");
    expect(
      await screen.findByText("Development detail: Email provider is disabled"),
    ).toBeInTheDocument();
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it.each(["invite", "recovery"])(
    "sets a password only for the account from a verified %s link",
    async (type) => {
      setHostname("localhost", `?type=${type}&token_hash=fixture-token`);
      vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
      mocks.verifyOtp.mockResolvedValue({
        data: { user: { id: "employee" }, session: {} },
        error: null,
      });
      mocks.getUser.mockResolvedValue({ data: { user: { id: "employee" } }, error: null });
      mocks.updateUser.mockResolvedValue({ error: null });
      render(<SignIn />);
      fireEvent.change(await screen.findByLabelText("New password"), {
        target: { value: "test-password" },
      });
      fireEvent.change(screen.getByLabelText("Confirm password"), {
        target: { value: "test-password" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save password" }));

      await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/", replace: true }));
      expect(mocks.verifyOtp).toHaveBeenCalledWith({ token_hash: "fixture-token", type });
      expect(mocks.updateUser).toHaveBeenCalledWith({ password: "test-password" });
      expect(mocks.getSession).not.toHaveBeenCalled();
    },
  );

  it("shows the same reset confirmation for any submitted address", async () => {
    mocks.resetPasswordForEmail.mockResolvedValue({ error: null });
    render(<SignIn />);
    fireEvent.click(await screen.findByRole("button", { name: "Forgot password?" }));
    fireEvent.change(screen.getByLabelText("Work email"), {
      target: { value: "employee@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByRole("status")).toHaveTextContent("If the address is registered");
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith("employee@example.test", {
      redirectTo: "http://localhost/auth",
    });
  });
});
