# Remaining directives — review fix report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`

This work is local only and has not been deployed. The parent owns the schema install and the production role/grant preflight. Only the new activity and history feature files, their tests and the draft migration changed. The rest of the dirty tree is untouched.

## 1. `lead_activities` is server-only (RLS and revokes)

`docs/schema-drafts/lead-activities.sql` now mirrors the private list-pass and Telnyx tables:

- `ENABLE ROW LEVEL SECURITY` with no policy.
- `REVOKE ALL ... FROM PUBLIC`.
- `REVOKE ALL` from `anon` and `authenticated` inside a `DO` block, so the same file also runs where those roles don't exist.
- No client grants and no `service_role` grant. The app uses its privileged Prisma connection, which owns the table; RLS isn't forced, so the owner keeps access.

`tests/local-db/lead-activities.integration.ts` runs inside a rolled-back transaction and adds Supabase-style default grants (ALL to anon/authenticated, SELECT to PUBLIC) before applying the draft. It then checks:

- RLS is on, not forced, and the owner is the connection user.
- There are zero policies.
- The ACL has no grantee other than the owner.
- `has_table_privilege` is false for every privilege for `anon` and `authenticated`.
- The owner can still SELECT and INSERT.
- `SET LOCAL ROLE anon` and `SET LOCAL ROLE authenticated` both get "permission denied".

Local staging already has `anon` and `authenticated`, so both denial probes ran and no roles were created. The test also splits SQL correctly around `$$` blocks now.

Parent preflight: confirm in production that the role the app's `POSTGRES_PRISMA_URL` connects as will own the table (or has BYPASSRLS), and that no default privileges re-grant it to client roles after install.

## 2 and 3. History: no false end, no unbounded or unordered tie queries

`src/lib/leads/history-page.ts` was rewritten. There are no more `before` + `LIMIT 200` tie queries.

**Canonical order:** millisecond-truncated time descending, then the prefixed id (`call:…` / `intent:…`) ascending by code point. SQL matches it with `date_trunc('milliseconds', …)` and `COLLATE "C"`, and the cursor comparison is the exact keyset predicate `(t < at) OR (t = at AND prefixed_id > id)`.

**Scanning:** each source is a stream that fetches batches of `limit+1` rows strictly after its own position.

- Intent batches are filtered for non-attempts and for child legs already stored on a call row (looked up per batch from the DB).
- The two streams are merged, and a stream is refilled only when it could still hold the next row.
- The page fills to `limit` unique attempts and returns `next` only when a further attempt exists.
- `next: null` means both sources are exhausted.
- If the scan budget (500 rows by default) runs out first, `next` is the stream's scan position, so a page can be short but is never a false end.
- Every query is bounded to `limit+1` rows.
- Recording URLs are never returned.

The source contract is injectable; tests use an in-memory source with the same keyset semantics.

## 4. Strict intent cursor

The intent id must be `intent:` followed by a lowercase 8-4-4-4-12 hex UUID. Input is matched literally and never normalized, so uppercase, braces, padding, whitespace, missing groups and all-dash strings are rejected with 400.

## 5. Marker UI

I found and fixed two issues:

- **Stale lead save.** On the lead page the marker wasn't keyed. If the client component instance was reused for another lead, an in-flight save or load for lead A could render A's markers or "Marked" status on lead B, and A's pending key could be reused for B.
  - Every request now targets the lead it started for.
  - Results apply only while that lead is still shown.
  - Pending keys are bound to their lead.
  - State resets when the lead changes.
  - The lead page now keys the marker by lead.
- **Double submit.** An in-flight guard ensures only one POST runs at a time.

Already correct and now covered by a regression test: POSTs abort at 10 seconds, the key is kept until the read-back confirms the exact marker, and a retry replays the same key, which the server answers with a 200 replay rather than a new row.

## Tests

**New regressions:**
- History: more than a page of duplicate intents ahead of an older unbound intent, with fewer calls than a page (the RED fixture). On the old code the first page went straight to older call rows, and the unbound intents never appeared on any page.
- History: 441 rows tied in one millisecond, with fetch size bounded to 26 and the same result regardless of storage order.
- History: scan-budget exhaustion returns a non-null `next`.
- Strict cursor rejection cases.
- Marker: a lead switch during an in-flight save, the real 10-second abort followed by a same-key retry, and a same-tick double click. The double-click test may also pass on the old code, because the disabled button already blocked a re-rendered second click; it now guards the in-flight ref.

**Results:**
- Focused: `tests/lead-activities-history-api.test.ts` 15 passed, `tests/email-marker-history-ui.test.tsx` 10 passed, `tests/lead-detail-page.test.tsx` 11 passed.
- Local database:
  - `tests/local-db/lead-activities.integration.ts`: 3 passed.
  - `tests/local-db/lead-history.integration.ts`: 1 passed. It uses real SQL with 230 calls and 210 intents in one millisecond with microsecond spread; 30 intents are already stored as call rows and must not appear. It adds missing Telnyx read columns temporarily and drops exactly those afterwards.
- Full suite: 85 files, 1055 tests, all passed. Typecheck, lint and build passed.

## Blockers and caveats

- **Older local-DB files fail (not part of this change).** The full local-DB run has 4 files failing at setup: `call-intents`, `call-lifecycle`, `lifecycle-guards` and `persistence`. Each fails because local staging is missing `leads.call_notes`, which the current Prisma schema expects. The call-notes draft isn't installed locally.
- **Install order.** History reads `calls.provider_call_id` and the `call_intents` Telnyx control-id columns. Production must have the Telnyx schema before this ships, as the earlier history code also required.
- **Not done here (owned by the parent):** the schema install, the production role/grant preflight, and deployment.
- **Email sequences and recording playback:** unchanged. Sequences are still absent, and playback is still not authorized.

## Changed files (this round)

- `docs/schema-drafts/lead-activities.sql`
- `src/lib/leads/history-page.ts`
- `src/components/leads/email-sent-marker.tsx`
- `src/app/dashboard/leads/[id]/page.tsx` (marker key only)
- `tests/lead-activities-history-api.test.ts`
- `tests/email-marker-history-ui.test.tsx`
- `tests/lead-detail-page.test.tsx` (mock moved to the `$queryRaw` source)
- `tests/local-db/lead-activities.integration.ts`
- `tests/local-db/lead-history.integration.ts` (new)
- this report
