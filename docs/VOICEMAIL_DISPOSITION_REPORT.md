# Voicemail disposition — report

Session: `d06b988b-e083-4e45-9ff6-5278c5224e29`  
Preserved production: `dpl_Dn1MUcdNn93e2ojYXfvSsRH4hFAX` (Email + clean Call notes). Local only; no secrets, deploy, provider mutation, or DB apply.

## Schema determination

- `Lead.sdrStatus` is `String` (`sdr_status` text), default `no_contact`. Local baseline has **no CHECK** constraint on allowed values.
- App allowlist is `SDR_STATUSES` + `leadUpdateSchema` `z.enum`.
- **No migration draft required.** Parent does not need to apply SQL for this change.

## Changed contracts

| Area | Change |
|------|--------|
| `SDR_STATUSES` | Added `{ value: "voicemail", label: "Voicemail" }` |
| `DIALABLE_SDR_STATUSES` | New shared list: `no_contact`, `follow_up_needed`, `callback_scheduled`, **`voicemail`**. Excludes `dnc`, `appointment_booked`, `not_interested`, `wrong_number`. |
| Dialer disposition | Options from `SDR_STATUSES` — Voicemail selectable; existing save-on-advance path PATCHes `{ sdrStatus: "voicemail" }` before next lead |
| Lead detail / workspace / disposition select | Same shared options |
| Leads board | Disposition filter (Any + all `SDR_STATUSES`); card label uses “Voicemail” |
| `GET /api/leads` | Accepts optional `sdrStatus=voicemail` via `listQuery` |
| Queue / intents | Telnyx + Twilio `eligibleLead`, list-pass SQL, next-lead review eligibility all use `DIALABLE_SDR_STATUSES` |
| Same-pass redial | Still blocked by `list_pass_visits`, not by excluding voicemail |
| Future pass / manual call | Voicemail remains dialable |
| Not added | Auto callback dates, SMS/email enrollment, provider-event inference of voicemail, silent-ringing changes, 30s timeout changes |

## Verification

| Command | Result |
|---------|--------|
| Focused voicemail / board / sequential Voicemail Hang up+Skip / queue eligibility | 12 passed |
| `TMPDIR=/tmp TMP=/tmp npm test` | **80 files, 990 tests passed**, ~141s |
| `npx eslint . --max-warnings 0` | exit 0 |
| `npx tsc --noEmit --incremental false --tsBuildInfoFile /tmp/crm-tsc.tsbuildinfo` | exit 0 |
| `npm run build` | exit 0 (prisma generate + next build) |

## Changed files (this task)

- `src/lib/leads/constants.ts` — `voicemail` + `DIALABLE_SDR_STATUSES`
- `src/lib/leads/query.ts` — optional `sdrStatus` on list filters
- `src/lib/dialer/individual-lead.ts` — dialable set + status message
- `src/lib/dialer/list-pass.ts` — SQL `IN` uses dialable list
- `src/lib/telnyx/call-intents.ts` / `call-lifecycle.ts`
- `src/lib/twilio/call-intents.ts`
- `src/app/api/dialer/next-lead/route.ts`
- `src/app/api/leads/route.ts`
- `src/components/leads/leads-board.tsx`
- `tests/voicemail-disposition.test.ts` (new)
- `tests/leads-board.test.tsx`
- `tests/sequential-dialer-ui.test.tsx`
- `tests/list-queue-api.test.ts`
- `tests/production-manual-calling.test.ts`
- `docs/VOICEMAIL_DISPOSITION_REPORT.md`
- `docs/VOICEMAIL_DISPOSITION_TASK.md` (task brief; untracked)

## Blockers

- **Not deployed.** Parent owns release after review.
- Provider `timeout_secs: 30` unchanged (user-disputed; out of scope).
- No silent-ringing investigation in this task.
- Same-pass no-redial relies on existing list-pass visits (not new status exclusion).
