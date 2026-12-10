import { Link, useNavigate } from "@tanstack/react-router";
import { Activity, Home, PlusCircle, History, CalendarCheck, LogOut } from "lucide-react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { voiceAuthChanging } from "@/lib/voice-intelligence";

const tabs = [
  { to: "/", label: "Home", icon: Home },
  { to: "/new", label: "New call", icon: PlusCircle },
  { to: "/history", label: "History", icon: History },
  { to: "/followups", label: "Follow-ups", icon: CalendarCheck },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  async function signOut() {
    window.dispatchEvent(new Event(voiceAuthChanging));
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    await navigate({ to: "/auth", replace: true });
  }
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b bg-card/95 backdrop-blur">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5 font-display font-semibold tracking-tight">
            <span className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground"><Activity className="size-5" aria-hidden="true" /></span>
            FieldIQ Pharma
          </Link>
          <nav aria-label="Main navigation" className="hidden gap-1 md:flex">
            {tabs.map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} activeOptions={{ exact: to === "/" }}
                className="flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-muted-foreground hover:bg-muted"
                activeProps={{ className: "bg-primary-soft text-primary" }}>
                <Icon className="size-4" aria-hidden="true" />{label}
              </Link>
            ))}
          </nav>
          <Button variant="ghost" size="icon" title="Sign out" aria-label="Sign out" onClick={signOut}>
            <LogOut className="size-5" />
          </Button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-28 pt-5 sm:px-6 sm:pt-8">{children}</main>
      <nav aria-label="Mobile navigation" className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 backdrop-blur md:hidden">
        <div className="mx-auto grid max-w-xl grid-cols-4 px-2">
          {tabs.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: to === "/" }}
              className="flex min-h-16 flex-col items-center justify-center gap-1 text-xs font-semibold text-muted-foreground"
              activeProps={{ className: "text-primary" }}
            >
              <Icon className="size-5" aria-hidden="true" />
              {label}
            </Link>
          ))}
        </div>
      </nav>
    </div>
  );
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return status === "approved" ? (
    <span className="rounded-full bg-success-soft px-2.5 py-1 text-xs font-semibold text-success">Approved</span>
  ) : (
    <span className="rounded-full bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning">Draft</span>
  );
}

export function fmtDateTime(s: string | null) {
  if (!s) return null;
  return new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
}
export function fmtDate(s: string | null) {
  if (!s) return null;
  return new Date(s + (s.length === 10 ? "T00:00:00" : "")).toLocaleDateString("en-IN", { dateStyle: "medium" });
}
