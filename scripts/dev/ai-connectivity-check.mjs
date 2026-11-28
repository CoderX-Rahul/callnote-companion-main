#!/usr/bin/env node
// FieldIQ AI connectivity check. Dependency-free, read-only, prints no secrets.
//
// Run from the project root (PowerShell):
//   node --env-file=.env.local scripts/dev/ai-connectivity-check.mjs
//   node --env-file=.env.local scripts/dev/ai-connectivity-check.mjs --requests 12
//
// It reads AI_BASE_URL, AI_API_KEY and AI_MODEL from the environment (the same variables the app uses),
// then separates "my network" problems from "the provider" problems:
//   1. DNS lookup (IPv4 and IPv6 addresses, timing)
//   2. Raw TCP connect to every address (shows a broken IPv6 or IPv4 path)
//   3. N tiny chat requests using Node's own fetch (the same HTTP stack as the app), in two child
//      processes: default address order vs IPv4-first, so an IPv6 problem shows up as a difference
//   4. A verdict table with what to do next.
// It sends a tiny prompt ("Reply with ok") with a 16-token cap. It never sends notes or master data.

import dns from "node:dns/promises";
import net from "node:net";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const REQUESTS = Math.min(30, Math.max(3, Number(argValue("--requests", "8")) || 8));
const TIMEOUT_MS = Math.min(120000, Math.max(5000, Number(argValue("--timeout", "30000")) || 30000));
const IS_WORKER = args.includes("--worker");

const baseURL = (process.env.AI_BASE_URL || "").trim().replace(/\/+$/, "");
const apiKey = (process.env.AI_API_KEY || "").trim();
const model = (process.env.AI_MODEL || "").trim();

function redact(text) {
  let out = String(text ?? "");
  if (apiKey) out = out.split(apiKey).join("[key]");
  return out.slice(0, 300);
}

function errorChain(error) {
  const parts = [];
  const seen = new Set();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current) && parts.length < 5) {
    seen.add(current);
    const code = current.code ? ` code=${current.code}` : "";
    parts.push(`${current.name ?? "Error"}: ${redact(current.message)}${code}`);
    current = current.cause;
  }
  return parts.join(" <- ");
}

function errorCode(error) {
  let current = error;
  const seen = new Set();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (current.code) return String(current.code);
    current = current.cause;
  }
  return error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : String(error?.message ?? "error").slice(0, 40);
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

// ---------------------------------------------------------------- worker: N chat requests
async function runWorker() {
  const results = [];
  const isGemini = /generativelanguage\.googleapis\.com/i.test(baseURL);
  const body = JSON.stringify({
    model,
    messages: [{ role: "user", content: "Reply with the single word ok." }],
    max_tokens: 16,
    ...(isGemini ? { reasoning_effort: "none" } : {}),
  });
  for (let i = 0; i < REQUESTS; i++) {
    const started = performance.now();
    try {
      const response = await fetch(`${baseURL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const ms = Math.round(performance.now() - started);
      let detail = "";
      if (!response.ok) detail = redact((await response.text()).replace(/\s+/g, " "));
      else await response.arrayBuffer();
      results.push({ ok: response.ok, status: response.status, ms, detail, retryAfter: response.headers.get("retry-after") });
    } catch (error) {
      results.push({ ok: false, status: 0, ms: Math.round(performance.now() - started), code: errorCode(error), detail: errorChain(error) });
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  process.stdout.write(JSON.stringify(results));
}

if (IS_WORKER) {
  await runWorker();
  process.exit(0);
}

// ---------------------------------------------------------------- parent
function line(text = "") {
  console.log(text);
}

if (!baseURL || !apiKey || !model) {
  line("AI_BASE_URL, AI_API_KEY and AI_MODEL must all be set (run with: node --env-file=.env.local <this file>).");
  line(`Currently: AI_BASE_URL ${baseURL ? "set" : "EMPTY"}, AI_API_KEY ${apiKey ? "set" : "EMPTY"}, AI_MODEL ${model ? "set" : "EMPTY"}`);
  process.exit(2);
}

let url;
try {
  url = new URL(baseURL);
} catch {
  line("AI_BASE_URL is not a valid URL.");
  process.exit(2);
}
const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));

line("FieldIQ AI connectivity check");
line("=".repeat(60));
line(`Node ${process.version} on ${os.platform()} ${os.release()}`);
line(`Target host: ${url.hostname}:${port}  model: ${model}  requests per run: ${REQUESTS}  timeout: ${TIMEOUT_MS} ms`);
const proxyNames = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS", "NODE_OPTIONS"].filter((n) => process.env[n] || process.env[n.toLowerCase()]);
line(`Proxy/TLS-related variables set: ${proxyNames.length ? proxyNames.join(", ") : "none"}`);
line();

// 1. DNS
line("1. DNS");
let addresses = [];
try {
  const started = performance.now();
  addresses = await dns.lookup(url.hostname, { all: true, verbatim: true });
  line(`   resolved ${addresses.length} address(es) in ${Math.round(performance.now() - started)} ms (order as the OS returns it):`);
  for (const a of addresses) line(`   - IPv${a.family}  ${a.address}`);
} catch (error) {
  line(`   DNS FAILED: ${errorChain(error)}`);
}
line();

// 2. TCP
line("2. TCP connect (5 s limit each)");
const tcp = [];
for (const a of addresses) {
  const result = await new Promise((resolve) => {
    const started = performance.now();
    const socket = net.connect({ host: a.address, port, timeout: 5000 });
    socket.once("connect", () => { socket.destroy(); resolve({ ok: true, ms: Math.round(performance.now() - started) }); });
    socket.once("timeout", () => { socket.destroy(); resolve({ ok: false, code: "TIMEOUT" }); });
    socket.once("error", (error) => { socket.destroy(); resolve({ ok: false, code: error.code || error.message }); });
  });
  tcp.push({ ...a, ...result });
  line(`   IPv${a.family}  ${a.address.padEnd(40)} ${result.ok ? `ok in ${result.ms} ms` : `FAILED (${result.code})`}`);
}
line();

// 3. Chat requests in two address-order modes
const self = fileURLToPath(import.meta.url);
function runMode(label, execArgv) {
  const child = spawnSync(process.execPath, [...execArgv, self, "--worker", "--requests", String(REQUESTS), "--timeout", String(TIMEOUT_MS)], {
    env: process.env,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  try {
    return { label, results: JSON.parse(child.stdout) };
  } catch {
    return { label, results: [], crash: redact(child.stderr || "worker produced no output") };
  }
}

line(`3. ${REQUESTS} tiny chat requests per mode (this takes about ${Math.ceil(REQUESTS * 2.5)} s per mode)`);
const modes = [runMode("default address order", []), runMode("IPv4 first", ["--dns-result-order=ipv4first"])];
const summaries = [];
for (const mode of modes) {
  if (mode.crash) {
    line(`   ${mode.label}: worker crashed: ${mode.crash}`);
    continue;
  }
  const total = mode.results.length;
  const okMs = mode.results.filter((r) => r.ok).map((r) => r.ms).sort((a, b) => a - b);
  const failures = mode.results.filter((r) => !r.ok);
  const byReason = {};
  for (const f of failures) {
    const key = f.status ? `HTTP ${f.status}` : f.code;
    byReason[key] = (byReason[key] || 0) + 1;
  }
  summaries.push({ label: mode.label, total, ok: okMs.length, byReason, failures, okMs });
  line(`   ${mode.label}: ${okMs.length}/${total} succeeded` + (okMs.length ? `  latency ms min ${okMs[0]} / median ${percentile(okMs, 50)} / p90 ${percentile(okMs, 90)} / max ${okMs[okMs.length - 1]}` : ""));
  if (failures.length) {
    line(`     failures by reason: ${Object.entries(byReason).map(([k, v]) => `${k} x${v}`).join(", ")}`);
    const sample = failures.find((f) => f.detail);
    if (sample) line(`     example: ${sample.detail}`);
  }
}
line();

// 4. Verdict
line("4. What this means");
const [def, v4] = summaries;
const failShare = (s) => (s ? 1 - s.ok / s.total : 1);
const reasons = new Set(summaries.flatMap((s) => Object.keys(s.byReason)));
const has = (pattern) => [...reasons].some((r) => pattern.test(r));
const v6 = tcp.filter((a) => a.family === 6);
const v4tcp = tcp.filter((a) => a.family === 4);

const notes = [];
if (!addresses.length) notes.push("DNS did not resolve. Check internet/VPN, or switch the Windows DNS server to 1.1.1.1 or 8.8.8.8 and re-run.");
if (v6.length && v6.every((a) => !a.ok) && v4tcp.some((a) => a.ok))
  notes.push("IPv6 connections fail while IPv4 works. Start the app with IPv4 first: use `node --dns-result-order=ipv4first --env-file=.env.local ./node_modules/vite/bin/vite.js dev` as the dev script.");
if (def && v4 && failShare(def) - failShare(v4) >= 0.25)
  notes.push("IPv4-first is clearly more reliable than the default. This points to an IPv6 or address-selection problem on your network. Use the IPv4-first dev script above.");
if (has(/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|ENETUNREACH|EHOSTUNREACH/) && tcp.length && tcp.every((a) => !a.ok))
  notes.push("No TCP connection to the provider works at all. Likely a firewall, antivirus web shield, VPN or ISP block. Try a phone hotspot to confirm; if the hotspot works, the problem is your normal network.");
if (has(/ECONNRESET|UND_ERR_SOCKET|EPIPE|terminated/))
  notes.push("Connections are being reset mid-request. Common causes: antivirus/proxy inspecting HTTPS, an unstable Wi-Fi or mobile link. Test on another network; the app's retries will help but cannot fix a link that drops constantly.");
if (has(/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/))
  notes.push("TLS certificate errors: an antivirus or company proxy is intercepting HTTPS. Export its root certificate and set NODE_EXTRA_CA_CERTS to that file (do NOT disable TLS verification).");
if (has(/HTTP 503/)) notes.push("HTTP 503 means the provider is overloaded. This is provider-side. The fix is retries with backoff plus a fallback model/provider (see the recommendations).");
if (has(/HTTP 429/)) notes.push("HTTP 429 means quota or rate limit. Check your plan's per-minute and per-day limits; backoff helps for per-minute limits only.");
if (has(/HTTP 401|HTTP 403/)) notes.push("HTTP 401/403: key invalid, revoked, wrong key type for this endpoint, or the API is not enabled for the project.");
if (has(/HTTP 400|HTTP 404/)) notes.push("HTTP 400/404: wrong model name or an unsupported request field for this model.");
if (has(/TIMEOUT/)) notes.push("Requests exceeded the timeout. If DNS and TCP were fine, the provider is slow right now; compare the latency numbers above with your AI_TIMEOUT_MS.");
if (!notes.length && summaries.every((s) => s.ok === s.total))
  notes.push("All requests succeeded in both modes. Your network and key are healthy right now. If the app still fails, the cause is more likely the larger real request (long prompt and the JSON schema), a busy period at the provider, or a rate limit, so check the failure kinds in the app's timing log and in the ai_draft_requests table.");
for (const n of notes) line(` - ${n}`);
line();
line("Share the output of this script (it contains no keys or note text) when asking for help.");
