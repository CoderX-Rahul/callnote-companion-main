import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { assertNoViteServerSecrets, assertRepositoryTarget, parseArgs, parseEnv, REPO_ROOT } from "./safety.mjs";

const args = process.argv.slice(2);
const { allowRemote } = parseArgs(args);
const lanIndex = args.indexOf("--lan");
const lanHttps = args.includes("--lan-https");
const lanHost = lanIndex < 0 ? undefined : args[lanIndex + 1];
const envPath = resolve(REPO_ROOT, ".env.local");
let localEnv;
try {
  localEnv = parseEnv(readFileSync(envPath, "utf8"));
} catch {
  console.error("Missing .env.local. Start Supabase and run npm run db:local:env first.");
  process.exit(1);
}

try {
  assertNoViteServerSecrets(localEnv);
  const serverUrl = localEnv.SUPABASE_URL;
  const clientUrl = localEnv.VITE_SUPABASE_URL;
  if (!serverUrl || !clientUrl) throw new Error("Set both SUPABASE_URL and VITE_SUPABASE_URL in .env.local.");
  if (serverUrl.replace(/\/+$/, "") !== clientUrl.replace(/\/+$/, "")) {
    throw new Error("SUPABASE_URL and VITE_SUPABASE_URL must target the same backend.");
  }
  const serverTarget = assertRepositoryTarget(serverUrl, allowRemote);
  assertRepositoryTarget(clientUrl, allowRemote);
  if (lanHttps && lanIndex < 0) throw new Error("--lan-https requires --lan.");
  if (lanIndex >= 0) {
    const addresses = Object.values(networkInterfaces()).flat();
    const isAssigned = addresses.some((entry) => entry?.family === "IPv4" && !entry.internal && entry.address === lanHost);
    const [first, second] = (lanHost ?? "").split(".").map(Number);
    const isPrivate = first === 10 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168);
    if (!isAssigned || !isPrivate || !serverTarget.isLocal || args.includes("--host")) {
      throw new Error("--lan requires an assigned private IPv4 address, a loopback Supabase backend, and no separate --host flag.");
    }
    const browserUrl = new URL(clientUrl);
    browserUrl.hostname = lanHost;
    if (lanHttps) {
      const port = Number(args[args.indexOf("--port") + 1]);
      if (!args.includes("--port") || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("--lan-https requires an explicit --port.");
      }
      localEnv.FIELDIQ_LAN_HTTPS = "1";
      localEnv.VITE_SUPABASE_URL = `https://${lanHost}:${port}/__fieldiq_supabase`;
    } else {
      localEnv.VITE_SUPABASE_URL = browserUrl.href.replace(/\/+$/, "");
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Local backend safety check failed.");
  process.exit(1);
}

const viteEntry = resolve(REPO_ROOT, "node_modules/vite/bin/vite.js");
const viteArgs = args.filter((arg, index) =>
  arg !== "--allow-remote" && arg !== "--lan-https" && (lanIndex < 0 || (index !== lanIndex && index !== lanIndex + 1)),
);
if (lanHost) viteArgs.push("--host", lanHost);
if (lanHttps && !viteArgs.includes("--strictPort")) viteArgs.push("--strictPort");
const child = spawn(process.execPath, ["--env-file=.env.local", viteEntry, "dev", ...viteArgs], {
  cwd: REPO_ROOT,
  env: { ...process.env, ...localEnv },
  stdio: "inherit",
});
child.on("error", () => {
  console.error("Could not start Vite.");
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = signal ? 1 : (code ?? 1);
});
