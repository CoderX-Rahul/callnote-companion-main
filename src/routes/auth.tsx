import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Activity, ClipboardCheck, FileText, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { getMasterData } from "@/lib/reports.functions";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — FieldIQ Pharma" },
      { name: "description", content: "Sign in to your FieldIQ Pharma demo reporting workspace." },
      { property: "og:title", content: "Sign in — FieldIQ Pharma" },
      {
        property: "og:description",
        content: "Sign in to your FieldIQ Pharma demo reporting workspace.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SignIn,
});

function isDevelopmentHost(hostname: string) {
  if (hostname === "localhost" || hostname === "[::1]") return true;
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return false;
  const octets = hostname.split(".").map(Number);
  if (octets.some((value) => value > 255)) return false;
  const [first, second] = octets;
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second! >= 16 && second! <= 31) ||
    (first === 192 && second === 168)
  );
}

export function SignIn() {
  const navigate = useNavigate();
  const verify = useServerFn(getMasterData);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [devError, setDevError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isLocalDev, setIsLocalDev] = useState(false);
  const [mode, setMode] = useState<"checking" | "signIn" | "reset" | "setup">("checking");
  const [notice, setNotice] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [setupUserId, setSetupUserId] = useState<string | null>(null);
  const startup = useRef<Promise<{ kind: "signIn" } | { kind: "setup"; userId: string }> | null>(
    null,
  );

  useEffect(() => {
    setIsLocalDev(import.meta.env.DEV && isDevelopmentHost(window.location.hostname));
    let active = true;
    startup.current ??= (async () => {
      const url = new URL(window.location.href);
      const tokenHash = url.searchParams.get("token_hash");
      const type = url.searchParams.get("type");
      if (tokenHash !== null || type === "invite" || type === "recovery") {
        url.searchParams.delete("token_hash");
        url.searchParams.delete("type");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
        if (!tokenHash || (type !== "invite" && type !== "recovery")) {
          throw new Error("This password link is invalid. Request a new link.");
        }
        const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
        if (error || !data.user || !data.session) {
          throw new Error("This password link is invalid or expired. Request a new link.");
        }
        return { kind: "setup" as const, userId: data.user.id };
      }
      return { kind: "signIn" as const };
    })();

    async function initialize() {
      try {
        const result = await startup.current!;
        if (!active) return;
        if (result.kind === "setup") {
          setSetupUserId(result.userId);
          setMode("setup");
          return;
        }
        setMode("signIn");
        const { data } = await supabase.auth.getSession();
        if (!data.session || !active) return;
        try {
          await verify();
          if (active) await navigate({ to: "/", replace: true });
        } catch {
          if (active)
            setError(
              "Your account is not provisioned for this workspace. Contact your administrator.",
            );
        }
      } catch (cause) {
        if (active) {
          setMode("signIn");
          setError(cause instanceof Error ? cause.message : "Sign-in could not be completed.");
        }
      }
    }

    void initialize();
    return () => {
      active = false;
    };
  }, [navigate, verify]);

  function switchMode(next: "signIn" | "reset") {
    setMode(next);
    setError("");
    setNotice("");
    setDevError("");
    setPassword("");
  }

  async function signInWithPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setDevError("");
    try {
      const { error: authError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (authError) throw authError;
      try {
        await verify();
      } catch (cause) {
        setError("Your account is not provisioned for this workspace. Contact your administrator.");
        if (isLocalDev) setDevError(cause instanceof Error ? cause.message : String(cause));
        return;
      }
      await navigate({ to: "/", replace: true });
    } catch (cause) {
      setError(
        "Sign-in could not be completed, or your account is not provisioned. Contact your administrator.",
      );
      if (isLocalDev) setDevError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function requestPasswordReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: new URL("/auth", window.location.origin).href,
      });
      if (error) throw error;
      setNotice("If the address is registered, you?ll receive a password reset email.");
    } catch {
      setError("Could not request a reset right now. Try again in a few minutes.");
    } finally {
      setBusy(false);
    }
  }

  async function setNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmation) {
      setError("The passwords must match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { data, error: sessionError } = await supabase.auth.getUser();
      if (sessionError || !setupUserId || data.user?.id !== setupUserId) {
        setError("Your session changed. Open your password link again.");
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setPassword("");
      setConfirmation("");
      setSetupUserId(null);
      setMode("signIn");
      try {
        await verify();
      } catch {
        setNotice("Password saved. Contact your administrator to activate workspace access.");
        return;
      }
      await navigate({ to: "/", replace: true });
    } catch {
      setError(
        "Could not save your password. Choose a different password or request a fresh link.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto grid min-h-screen w-full max-w-6xl content-center gap-5 p-4 sm:p-6 lg:grid-cols-[1.2fr_1fr] lg:gap-8">
      <section
        className="workspace-hero relative isolate overflow-hidden rounded-3xl bg-hero p-6 text-white sm:p-10"
        aria-labelledby="fieldiq-title"
      >
        <div className="relative z-10">
          <div className="flex items-center gap-3 font-display font-semibold">
            <span className="grid size-10 place-items-center rounded-xl border border-white/30 bg-white/10">
              <Activity className="size-5" aria-hidden="true" />
            </span>
            FieldIQ Pharma
          </div>
          <h1
            id="fieldiq-title"
            className="mt-6 max-w-lg text-3xl font-semibold leading-tight sm:mt-10 sm:text-5xl"
          >
            Turn doctor visits into actionable reports.
          </h1>
          <ul className="mt-6 grid gap-3 text-sm text-white/90 sm:mt-9">
            <li className="flex items-center gap-3">
              <FileText className="size-5 shrink-0" aria-hidden="true" /> Turn visit notes into
              editable AI drafts
            </li>
            <li className="flex items-center gap-3">
              <ClipboardCheck className="size-5 shrink-0" aria-hidden="true" /> Route overdue
              follow-ups to the assigned manager
            </li>
            <li className="flex items-center gap-3">
              <TrendingUp className="size-5 shrink-0" aria-hidden="true" /> Track booked orders,
              schemes and PTR coverage
            </li>
          </ul>
        </div>
      </section>
      <section
        className="flex flex-col justify-center gap-4 rounded-3xl border bg-card p-6 shadow-card sm:p-8"
        aria-labelledby="sign-in-title"
      >
        <h2 id="sign-in-title" className="font-display text-2xl font-semibold">
          {mode === "setup"
            ? "Set your password"
            : mode === "reset"
              ? "Reset password"
              : isLocalDev
                ? "Developer sign-in"
                : "Employee sign-in"}
        </h2>
        {mode === "checking" && (
          <p role="status" className="text-sm text-muted-foreground">
            Checking sign-in?
          </p>
        )}
        {mode === "signIn" && (
          <>
            <p className="text-sm text-muted-foreground">
              {isLocalDev
                ? "Use a local demo account to open your workspace."
                : "Use the account provided by your company administrator."}
            </p>
            <form className="flex flex-col gap-3" onSubmit={signInWithPassword}>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Email
                <Input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Password
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </label>
              <Button type="submit" className="mt-2 min-h-11" disabled={busy}>
                {isLocalDev ? "Sign in locally" : "Sign in"}
              </Button>
            </form>
            <Button
              variant="link"
              className="self-start px-0"
              onClick={() => switchMode("reset")}
              disabled={busy}
            >
              Forgot password?
            </Button>
          </>
        )}
        {mode === "reset" && (
          <form className="flex flex-col gap-3" onSubmit={requestPasswordReset}>
            <label className="flex flex-col gap-1 text-sm font-medium">
              Work email
              <Input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>
            <Button type="submit" disabled={busy}>
              Send reset link
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => switchMode("signIn")}
              disabled={busy}
            >
              Back to sign-in
            </Button>
          </form>
        )}
        {mode === "setup" && (
          <form className="flex flex-col gap-3" onSubmit={setNewPassword}>
            <label className="flex flex-col gap-1 text-sm font-medium">
              New password
              <Input
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              Confirm password
              <Input
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                required
              />
            </label>
            <Button type="submit" disabled={busy}>
              Save password
            </Button>
          </form>
        )}
        {notice && (
          <p role="status" className="text-sm text-muted-foreground">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {isLocalDev && devError && (
          <p className="text-sm text-muted-foreground">Development detail: {devError}</p>
        )}
        {error && mode === "signIn" && (
          <Button
            variant="ghost"
            onClick={async () => {
              await supabase.auth.signOut();
              switchMode("signIn");
            }}
          >
            Use another account
          </Button>
        )}
      </section>
    </main>
  );
}
