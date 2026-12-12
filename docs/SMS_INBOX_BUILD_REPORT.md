# SMS inbox build report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`
Status: **local only.** Not deployed, schema not installed, no provider configuration changed, nothing sent.

## What was built

Receive-only CRM text inbox for the dialer numbers.

### Schema draft — `docs/schema-drafts/sms-inbox.sql`
Additive, private tables, each with `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC`, and a revoke from `anon`/`authenticated` when those roles exist. Rollback block drops all four.
- `sms_conversations`: unique `(owned_number, remote_number)` (both E.164), `lead_id` (FK `ON DELETE SET NULL`), `link_state` linked/unlinked/ambiguous with a check tying `linked` to a non-null lead, `last_message_at`.
- `sms_messages`: inbound only, `provider_message_id` unique, body, media count, `received_at`, `read_at`.
- `sms_provider_events`: webhook `data.id` primary key (signed replay dedup).
- `sms_consent`: per `(owned_number, remote_number)` STOP/START state, keyword, `occurred_at`.

### Webhook — `POST /api/telnyx/messaging`
`src/lib/sms/inbound.ts`, `src/lib/sms/config.ts`
- Settings fail closed: returns 503 unless `TELNYX_SMS_INBOX_ENABLED=true`, `TELNYX_MESSAGING_PROFILE_ID` (UUID) and `TELNYX_SMS_NUMBERS` (E.164 list) are all valid.
- Authentication reuses the existing `authenticateTelnyxWebhook` (Telnyx SDK `webhooks.unwrap`: exact raw body, Ed25519 signature, timestamp tolerance) with `TELNYX_PUBLIC_KEY`.
- Only `message.received` is processed; other event types return 200 `ignored`.
- Binding is mandatory: `payload.messaging_profile_id` must equal the configured profile and there must be exactly one `to` number that is in the configured list (403 otherwise). Owned numbers come from server config, never from the request.
- One transaction: event insert `ON CONFLICT DO NOTHING` (duplicate = no-op), conversation upsert with `GREATEST(last_message_at)` (out-of-order safe), message insert unique on provider id, consent upsert only when the message is newly stored and is an exact keyword, and only if newer than the stored consent.
- STOP/START: the whole trimmed message must equal a configured keyword (case-insensitive). "please stop" or "STOP!" do not change consent. Keyword lists are configurable (`TELNYX_SMS_OPT_OUT_KEYWORDS`, `TELNYX_SMS_OPT_IN_KEYWORDS`) and must not overlap.
- Never replies, auto-responds or forwards (no forwarding to 917).
- MMS: media is counted, URLs are not stored (Telnyx URLs expire after 30 days).

Payload schema source: https://developers.telnyx.com/docs/messaging/messages/receiving-webhooks (fields `data.id`, `data.event_type`, `data.occurred_at`, `payload.id`, `payload.messaging_profile_id`, `payload.from.phone_number`, `payload.to[].phone_number`, `payload.text`, `payload.media[]`, `payload.received_at`; duplicates and out-of-order delivery are documented).

### Lead linking
Exact canonical phone using the dialer rule (`+` plus digits with only spaces, dashes, parentheses). One match links; two or more mark the conversation `ambiguous` and leave it unlinked; zero leaves it `unlinked`.

### Access — `src/lib/sms/inbox.ts`
- Admin: all conversations, including unknown and ambiguous numbers.
- Sales manager: linked conversations only.
- Rep: conversations linked to leads where they are setter or closer.
- Clients and other roles: 403. Out-of-scope conversation ids return 404.

### APIs
- `GET /api/inbox/conversations`: keyset paged list, unread total, `receiving` flag, `reply` capability.
- `GET /api/inbox/conversations/[id]`: keyset paged thread (newest first from the API).
- `POST /api/inbox/conversations/[id]` (same-site only): `{action:"read", upTo}` marks unread messages up to that time (idempotent); `{action:"reply", text}` always returns 409 with the STOP notice or the "replies not enabled" reason. Nothing is sent.

### UI — `/dashboard/inbox` ("Inbox" in the sidebar for sales roles)
`src/components/inbox/inbox-view.tsx`, `src/app/dashboard/inbox/page.tsx`
- Mobile conversation list with unread badges, link notes for unknown/ambiguous numbers, load more.
- Thread oldest first, "Received" timestamps, load older, attachment count, marks read once on open.
- "Receiving is not configured" banner until the config is valid.
- Reply composer is visible but disabled with the reason; STOP notice when the contact opted out.
- Only persisted messages are shown; there are no sample conversations.

## Tests executed
- `tests/local-db/sms-inbox.integration.ts` (2, real local Postgres, synthetic Ed25519 keys): RLS/grants in a rolled-back transaction; not-configured 503; signed replay and redelivery dedup; wrong profile, wrong destination, wrong key, stale timestamp (403), malformed (400), ignored events, none stored; link states; STOP then older late START stays opted out; generic text leaves consent alone; `last_message_at` never moves back; rep/manager/admin/client scope and rep 404 on ambiguous; read idempotency (3, 0, 1); reply 409s; gap-free pagination; fetch never called. Tables dropped afterwards.
- `tests/sms-inbox.test.tsx` (4): config fails closed, exact keywords, payload parsing, banner, thread behavior.
- `tests/navigation-access.test.tsx` (10).
- Full suite: 88 files, 1076 tests passed. Local DB (sms-inbox, email-sequences, lead-activities, lead-history): 4 files, 8 tests passed.
- `npm run typecheck`, `npm run lint`, `npm run build`: pass.

## Provider provisioning prerequisites (parent, after review/deploy)
1. Install `docs/schema-drafts/sms-inbox.sql` and run the role/grant preflight (server connection must keep access; `anon`/`authenticated` must have none).
2. Create a Telnyx messaging profile (the account currently has none) with webhook URL `https://<production host>/api/telnyx/messaging`.
3. Assign the 5 dialer numbers to that profile.
4. Set env: `TELNYX_SMS_INBOX_ENABLED=true`, `TELNYX_MESSAGING_PROFILE_ID=<profile uuid>`, `TELNYX_SMS_NUMBERS=<comma-separated E.164>`; `TELNYX_PUBLIC_KEY` is already used by voice. Optional keyword overrides.
5. Decide the Telnyx profile-level opt-out auto-reply setting; the CRM itself never auto-replies.
6. Before enabling replies: verify outbound messaging and 10DLC campaign registration, then build the actual send path (currently none exists).

## Remaining items
- No admin UI to manually link unknown or ambiguous conversations to a lead.
- Unread badge is on the inbox page, not in the sidebar.
- MMS media is not stored.
- Replies are blocked by design; no outbound transport exists.
- Email integration untouched (pending sender confirmation).
- Pre-existing: 4 older local-db files fail because local staging lacks `leads.call_notes`.
