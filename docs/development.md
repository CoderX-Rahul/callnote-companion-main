# Development and onboarding

## Local setup

Use Node.js 22.13+ on the Node 22 line (or a newer compatible Node release), npm, and a running Docker-compatible engine. Run `npm ci` from the repository root to install the locked application dependencies. The local setup scripts invoke the Supabase CLI through `npx supabase`. The CLI is separate from the application lockfile and first use may require registry access.

Run `npm run db:local:start`, then `npm run db:local:env`, `npm run db:local:migrate`, and `npm run db:local:seed`. This starts the local services, generates local environment values, applies the SQL migration journal, and creates fictional development users. Run `npm run dev:local` and sign in with a generated account from the ignored `dev-users.local` file. For synthetic draft generation, use the loopback AI mock below. Live extraction and Sarvam dictation require separate provider configuration.

## Environments

`npm run db:local:env` writes `.env.local` from the isolated `fieldiq-local` Supabase stack (API port 56321, PostgreSQL port 56322). Run it before adding AI settings. Keep generated credentials, private keys, and `dev-users.local` out of Git. The tracked `.env` contains the linked project's endpoint, project identifier, and publishable key. The local target guard reads the linked endpoint and project identifier to protect that backend.

| Variables | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` | Browser-visible backend configuration |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_PROJECT_ID` | Server-side backend configuration |
| `SUPABASE_SERVICE_ROLE_KEY` | Privileged server access. Keep server-side. |
| `DATABASE_URL` | Local migration and database test scripts |
| `LOVABLE_API_KEY` | Lovable Gateway credential |
| `AI_API_KEY`, `AI_MODEL`, optional `AI_BASE_URL` | Override the gateway with OpenAI or an OpenAI-compatible provider |
| `AI_FALLBACK_*`, `AI_TIMEOUT_MS`, `AI_MAX_RETRIES`, `AI_TOTAL_DEADLINE_MS`, `AI_TIMING_LOGS` | Optional failover, request limits, and development timing logs |

Only publishable settings belong in `VITE_*`. See [the template](../.env.example) for options and [maintainer notes](../AGENTS.md) for exact retry limits, LAN setup, and local isolation checks. Use the supplied SQL migrations in journal order. The local runner applies them with `npm run db:local:migrate` and supports `-- --dry-run`.

## AI without provider credentials

In a separate terminal, run `node scripts/dev/mock-ai-server.mjs 8787`. Add these fictional values to the generated `.env.local`, then restart the development server.

```dotenv
AI_BASE_URL=http://127.0.0.1:8787/success
AI_API_KEY=local-mock-placeholder
AI_MODEL=mock-fieldiq
```

Use fictional notes with the mock. `npm run ai:check` tests configured provider connectivity and can display redacted provider errors. `npm run ai:schema-check` runs a fictional note through the configured override models. Both commands are optional.

## Company onboarding

1. Enable Supabase email authentication and disable public signups. Configure the FieldIQ origin as the Auth Site URL and allow its `/auth` redirect.
2. Configure the invite and password recovery email templates in Supabase Auth. If your checkout includes local template overrides, restart the local stack to load them.
3. Create an organization and invite the employee. Create an active `mr_profiles` row tied to the Auth user ID, with the organization, name, employee code, role, and reporting manager as applicable. Roles are `admin`, `mr`, `asm`, `rsm`, `zsm`, and `nsm`.
4. Assign doctors and products to the organization via `organization_id`. Use unique record IDs and attach schemes to their owned products. Leave `use_sample_catalog` disabled for real organizations.
5. Verify invitation, password recovery, employee deactivation, catalog isolation, and hierarchy access before importing a roster.

## Build and deployment

The Lovable Vite preset builds the TanStack Start server through Nitro and generates Cloudflare Worker configuration in `.output`. Public Supabase settings are needed at build time and server configuration is needed at runtime. Set service-role and AI credentials through the hosting environment's secret settings. The repository is linked to Lovable, where pushes to the connected branch sync to the editor.

The existing `npm run preview` command can return HTTP 500 because the TanStack preview plugin looks for `dist/server/server.js` while this build emits Worker output under `.output`. Use `npm run dev:local` for local walkthroughs.

## Online FieldIQ Voice

The New Call form can offer an optional Sarvam recording flow. In your generated .env.local, set FIELDIQ_VOICE_PROVIDER to sarvam, set SARVAM_API_KEY to your server-side subscription key, and set FIELDIQ_VOICE_ORGANIZATIONS to a comma-separated list of authorized organization UUIDs. Restart the development server and sign in to an authorized organization. Apply migrations through 0026 before syncing the first voice note. Use HTTPS or localhost and synthetic notes when validating a provider account.

Optional organization vocabulary uses FIELDIQ_VOICE_TERMS_<ORG_UUID_WITH_UNDERSCORES>. Replace hyphens with underscores and uppercase the UUID. The value is a JSON array of fictional or authorized brand names, molecules, strengths, competitor names, and commercial phrases. FieldIQ also sends shared terminology and product names from the verified organization catalog. Sarvam accepts up to 50 keyterms, each at most 64 characters. Keyterms influence recognition. The review step preserves the provider output and lets the representative verify ambiguous names and amounts.

Select **Dictate with Sarvam**, record a clip of up to 25 seconds, stop, and select **Send to Sarvam**. Sarvam auto-detects the spoken language and returns English text. FieldIQ separately requests the source transcript for comparison, so each clip makes two Sarvam requests. After checking and editing the English result, choose **Use this note**. The existing **Save locally** and **Create draft now** actions remain separate. The queue stores text only. When a draft is created, its immutable original note is the reviewed text used for extraction. A separate immutable column stores the original voice transcription and is shown in scoped review. Report approval follows the existing workflow.

This implementation submits an in-memory clip with a shared 20-second provider timeout. The authenticated server checks account and organization before loading vocabulary or contacting Sarvam. Each server instance permits one concurrent transcription and up to six attempts per minute per profile. Failed uploads can be explicitly retried. FieldIQ stores no audio files. A pending clip remains in the page until successful upload, clearing, retake, or navigation. The configured provider handles audio according to the applicable provider agreement. Operational logs record request outcomes, byte size, and elapsed time without audio, transcript, user identifiers, or API keys. Set FIELDIQ_VOICE_COST_INR_PER_MINUTE to your contract rate to log a rough estimate from browser-reported recording time, including pauses. Use the provider billing console for actual charges.

Sarvam online transcription requires a connection and returns text after upload. When offline, type and save locally. See the [Sarvam REST guide](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api) and [keyterms guide](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/how-to/keyterms).
