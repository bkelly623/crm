# Remaining directives: checkpoint report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`. **Checkpoint at the 600s budget; the work is incomplete.** Local only: no commit, deploy, external APIs, real email, calls, secrets or schema installation. Browser call state and audio were not touched. The cumulative dirty tree is preserved.

## Findings from inspection

- **Email sequences: no integration exists.**
  - No sequence or campaign model is in `prisma/schema.prisma`.
  - No provider SDK or API is in `src` (searched: sequence, campaign, instantly, smartlead, lemlist, sendgrid, resend, mailgun).
  - `/dashboard/pipeline` is a placeholder page titled "Sequences": "Planned manual follow-up plans. No sequences run and no messages are sent."
  - **Not implemented, by design.** I did not invent content or a stub enrollment.
- **Recording playback is blocked by an explicit policy.**
  - `src/app/api/twilio/recording/route.ts` returns 403: "No approved per-call consent authority exists… Never attach, fetch, transcribe or expose this audio."
  - Intents are issued with `recording: "do-not-record"`, and history shows "Recording on file (playback not authorized)".
  - **Not implemented.** Recording-off is unchanged.
- **Call history** is assembled only in `src/lib/leads/attempt-history.ts`. The lead page reads the top 50 calls and the top 50 intents and shows "Older attempts are not listed."
- **No activity table exists for a manual email marker.**
  - The only candidate was `tasks`, which models follow-ups to do. Storing a past "email sent" there would conflate the two.
  - So I drafted an additive table instead.

## Completed and tested locally

| Item | Files | Evidence |
|---|---|---|
| Additive draft migration for human-asserted email activity (`kind` CHECK allows only `email_sent_manual`; cascades with the lead; rollback = `DROP TABLE`) | `docs/schema-drafts/lead-activities.sql` | `npx vitest run --config tests/local-db/vitest.config.ts tests/local-db/lead-activities.integration.ts`: **1 passed**. It runs on the real local staging DB inside a rolled-back transaction, inserts a row, rejects any other kind, leaves the `calls`/`call_intents` counts unchanged, and confirms the table is absent afterwards. |

## Implemented, typechecked and linted, but not yet unit-tested (checkpoint)

- **`/api/leads/[id]/activities`** (`src/app/api/leads/[id]/activities/route.ts`, `src/lib/leads/activities.ts`)
  - **Scope:** the lead must be visible under `salesLeadScope`, otherwise 404.
  - **POST:** same-site only. The body must be exactly `{kind:"email_sent_manual"}`. It inserts one row and sends nothing. It never touches calls, intents, sdr status or notes.
  - **GET:** lists that lead's markers, newest first.
  - **Before the table is installed:** both methods fail closed with 503 "Manual email marking is not available yet."
- **`/api/leads/[id]/history?beforeAt&beforeId`** (`src/app/api/leads/[id]/history/route.ts`, `src/lib/leads/history-page.ts`)
  - **Scope:** the same lead scoping; a malformed cursor returns 400.
  - **Paging:** a keyset page in the exact `leadAttempts` order. Each source returns limit+1 strictly older rows, plus the rows in the cursor's millisecond (handled with a 1ms window for microsecond timestamps).
  - **Deduplication:** an intent whose recipient leg is stored as a call row on another page is dropped as a duplicate.
  - **Recording:** the output reuses `LeadAttempt`, so recording URLs are never returned.
- `npm run typecheck`: exit 0. ESLint on these files with `--max-warnings 0`: exit 0.

## Not done yet (next steps)

1. Route unit tests: auth (401/403/404, including cross-lead), same-site, strict body, 503 when the table is missing, and no `recordingUrl` in responses.
2. History tests: page ordering and cursor continuity across ties, intent deduplication, and the "after cursor" filter.
3. **UI (the features are not usable end-to-end until this is done):**
   - On the lead page and in the dialer, a "Mark email sent (manually)" button. It posts, then renders the persisted marker labeled "Email sent — manually marked (not sent by the CRM)", alongside call history, and the marker survives reload.
   - A "Load older history" client control. The server page currently merges the top 50 of each source. The control must start from the last *continuous* attempt (newest of the two per-source oldest timestamps when truncated) and drop IDs already shown, so there are no gaps or duplicates. The existing `lead-detail-page` tests assert today's text and must keep passing.
4. Full `npx vitest run`, `npm run lint` and `npm run build` after the above.

## Blockers needing a decision or the parent

- **Schema install:** the parent must review and apply `docs/schema-drafts/lead-activities.sql` in production. Until then, manual marking returns 503 by design.
- **Email sequences need all of the following:** a chosen sending provider and account, a verified sending domain (SPF/DKIM/DMARC), user-approved sequence content and steps, unsubscribe and suppression handling (CAN-SPAM), and storage for sequences, enrollments and send events.
  - Minimal design: a `sequences` table (steps), an `enrollments` table (lead, sequence, state, `next_step_at`), and a send ledger. Enrollment would default to paused/manual with no automatic sends, and a worker would send only explicitly started steps.
  - None of this exists, so no button was added.
- **Recording playback needs:** an approved per-call consent authority and recording policy, enabling recording at issuance, a provider recording-storage contract, and an authorized streaming proxy that checks lead scope and never returns raw provider URLs. All of this is currently prohibited by code and policy.
- Callbacks/reputation, sourcing and git commit/push are owned by the parent; none were done here.
