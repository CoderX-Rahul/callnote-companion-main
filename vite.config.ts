// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { readFileSync } from "node:fs";
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

const lanHttps = process.env["FIELDIQ_LAN_HTTPS"] === "1";
const backend = lanHttps ? new URL(process.env["SUPABASE_URL"] ?? "") : undefined;
if (backend && !["127.0.0.1", "localhost", "[::1]"].includes(backend.hostname)) {
  throw new Error("The LAN HTTPS proxy requires a loopback Supabase backend.");
}

export default defineConfig({
  ...(backend
    ? {
        vite: {
          server: {
            https: {
              key: readFileSync(new URL("./.fieldiq-https.local/server-key.pem", import.meta.url)),
              cert: readFileSync(
                new URL("./.fieldiq-https.local/server-cert.pem", import.meta.url),
              ),
            },
            proxy: {
              "^/__fieldiq_supabase/auth/v1/": {
                target: backend.origin,
                rewrite: (path: string) => path.replace(/^\/__fieldiq_supabase/, ""),
              },
            },
          },
        },
      }
    : {}),
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
