# Remove daily attempt cap

Session: `d06b988b-e083-4e45-9ff6-5278c5224e29`
Status: local source only. Not deployed. Parent deletes `TELNYX_DAILY_ATTEMPT_CAP`. A leftover value is ignored and does not configure a limit.

## Removed

- `dailyAttemptCap()` and `TelnyxConfig.cap`. No replacement number (no 20, 25, or 1000).
- `"cap_reached"` and the extra cap/timezone fields on `TelnyxFlowError`.
- `TELNYX_DAILY_ATTEMPT_CAP` from `loadTelnyxConfig` and `telnyxMisconfiguredNames`.
- The issuance `count(*) AS attempts` query and the throw that compared it to the cap.
- Intent route 429 `{ issued: false, reason: "cap_reached", cap, timezone }`.
- Browser message “Daily attempt cap reached. Retry after the cap window.”

## Unchanged

- One-call leases, DNC, auth, owned caller identity, and once-per-pass exclusion.
- `TELNYX_ATTEMPT_TIMEZONE` remains required. Empty timezone still fails closed.
- Calls-today count reporting. It does not gate calls.
- Provider spending controls (not in this repo).
- Ringback and webhook patches (parent already passed the independent suite).

## Regression

`tests/telnyx-call-flow.test.ts`: with the mock ready to return 25 attempts and `TELNYX_DAILY_ATTEMPT_CAP` set to `1` or `20`, issuance still inserts and the intent route returns 201. SQL does not include `AS attempts` or `date_trunc('day'`.

## Verification

| Command | Result |
| --- | --- |
| `npx vitest run tests/telnyx-call-flow.test.ts` | exit 0, 1 file, 18 passed |
| `npm test` (`TMPDIR=/tmp`) | exit 0, 75 files, 949 passed |
| `npx eslint . --max-warnings 0` | exit 0 |
| `npx tsc --noEmit --incremental false --tsBuildInfoFile /tmp/crm-tsc.tsbuildinfo` | exit 0 |
| `npm run build` | exit 0 |

No credential, provider, or production writes.

## Blockers

None in this scope. Parent owns env deletion and any later deploy.
