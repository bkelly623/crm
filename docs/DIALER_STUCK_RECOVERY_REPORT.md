# Reservation failure after the mode-split release

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. Worker performed local source changes only. Parent subsequently verified and deployed the repair; no prospect calls or production database/provider mutations.

## Parent release verification
- Full suite: 67 files / 903 tests passed. Lint, typecheck and production build passed.
- Real local PostgreSQL/Prisma regression: tests/local-db/telnyx-advisory-lock.integration.ts passed; executeRaw succeeds, queryRaw reproduces P2010, row counts unchanged.
- Production deployed as dpl_AemwNcRF1tqZMNbHfvmZ6paBmUjF, immutable https://crm-lxmgzmmbj-b-kellys-projects.vercel.app. Independent canonical alias inspect confirmed READY and https://crm-sepia-xi.vercel.app points to this release. Anonymous intent API correctly returns401.
- Signed-in phone connection/audio/automatic progression still require handset acceptance. No claim that tests or deployment prove a successful call.
- Existing install audit still reports16 vulnerabilities (5 moderate,9 high,2 critical); no unrelated blind dependency upgrade.

## Parent production observations

Canonical alias was still READY `dpl_DRi7KYJb3Jj2enMhN8LwiarywfYZ`. In the last two hours of Vercel logs (limit 200), the parent saw two `POST /api/dialer/intents` responses of 409, each preceded by `next-lead` 200 and `telnyx/token` 200. After that, repeated `GET /api/dialer/intents` returned 200. No intent-specific reconcile path was observed. Production read-only query: zero `call_intent_leases` and zero Telnyx `call_intents`. The screenshot lead Fred J. Moyer Plumbing Inc. is active / `no_contact` with a dialable phone, so that screen was not a held production lease. The exact production exception text was not logged; the route returned a generic 409.

## Reproduced root cause

`issueTelnyxCallIntent` takes `pg_advisory_xact_lock` inside the issuance transaction, before the intent insert. That function returns `void`. Parent ran the same SQL through real Prisma on local loopback PostgreSQL: `$queryRaw` fails with P2010 (`Failed to deserialize column of type void`); `$executeRaw` passes. The transaction aborts before insert, which matches zero Telnyx intents and zero leases. The route then mapped every unexpected error, including that P2010, to `{ error: "Call reservation unavailable" }` with status 409.

The browser made that worse. `request()` threw away every non-2xx body. `start()` set `issuanceAttempted` before POST, then `uncertain()` on any failure. A later GET `{ intent: null }` stays locked whenever `issuanceAttempted` is true. A generic 409 is not proof the reservation was rolled back.

An earlier adapter change treated Telnyx `recovering` as ignorable and `destroy` as a normal hangup. That was the wrong live diagnosis: the 409s happened before SDK connect. `recovering` is transport loss and must stop the session. `destroy` is not a clean disconnect. Only `hangup` was mapped to the error/cancel/reject path that should be a local disconnect.

## Repair

The advisory lock SQL is unchanged and still runs inside the same transaction. It now uses `$executeRaw`. `$queryRaw` of that void call throws P2010 in the mocked transaction and in the local integration test, which rolls back and writes nothing. Parent runs that integration test with the local staging credentials.

Known pre-insert refusals (`forbidden`, `invalid_caller`, `cap_reached`, `unavailable`, `disabled`, `misconfigured`, `schema_inactive`, `parking_required`) return `{ issued: false, reason }`. `reserved` returns that signal plus the existing intent from `readVoiceIntentStatus`. If that read is missing or throws, the response is 503 without `issued: false`. Any other error, including a database failure on the lock, is 503 `{ error: "Call reservation unavailable" }` with no `issued` field.

The client unlocks and does not connect only when the body matches that not-issued schema. A generic 409 or a 503 stays uncertain, including after a later empty snapshot. `reserved` applies the returned lease and does not place a new browser leg. A double click issues one POST. A definite rejection stops the sequential session and does not call the next lead again.

`adaptTelnyxClient` maps `hangup` to `disconnect` only, `recovering` to `reconnecting` (uncertain, no redial), and `destroy` to `error` / `cancel` / `reject`.

## Commands

Red, before this repair: `$queryRaw` of `SELECT pg_advisory_xact_lock(...)` is P2010 on local Prisma (parent probe). The generic 409 path left `issuanceAttempted` true.

Green, this session:

```bash
npx vitest run tests/telnyx-advisory-lock.test.ts tests/telnyx-call-flow.test.ts tests/intent-not-issued.test.ts tests/dialer-stuck-recovery.test.ts tests/telnyx-browser.test.ts tests/browser-dialer.test.ts tests/sequential-session.test.ts --reporter=dot
npx eslint src/lib/telnyx/call-intents.ts src/app/api/dialer/intents/route.ts src/components/dialer/browser-dialer.ts src/components/dialer/telnyx-sdk-adapter.ts tests/telnyx-call-flow.test.ts tests/telnyx-advisory-lock.test.ts tests/intent-not-issued.test.ts tests/dialer-stuck-recovery.test.ts tests/telnyx-browser.test.ts tests/local-db/telnyx-advisory-lock.integration.ts --max-warnings 0
npx tsc --noEmit --incremental false --pretty false
```

96 tests passed. ESLint and `tsc --noEmit --incremental false` exited 0. The local integration file was not executed here. Parent runs the full suite, build, deploy, and `tests/local-db/telnyx-advisory-lock.integration.ts`.

## Certainty

The P2010 failure is reproduced on local Prisma and explains zero production Telnyx rows. The production exception string itself was not in the logs, so a different 409 on that exact deploy is not separately captured. A generic 409 from the old deployment still must not unlock the dialer. Lost responses and unknown commit errors stay uncertain.

## Changed files

- `src/lib/telnyx/call-intents.ts`
- `src/app/api/dialer/intents/route.ts`
- `src/components/dialer/browser-dialer.ts`
- `src/components/dialer/telnyx-sdk-adapter.ts`
- `tests/telnyx-call-flow.test.ts`
- `tests/telnyx-advisory-lock.test.ts`
- `tests/local-db/telnyx-advisory-lock.integration.ts`
- `tests/intent-not-issued.test.ts`
- `tests/dialer-stuck-recovery.test.ts`
- `tests/telnyx-browser.test.ts`
- `docs/DIALER_STUCK_RECOVERY_REPORT.md`
