# Hang up and reload repair

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. Worker made no external changes. Parent subsequently deployed this scoped recovery/SDK repair; no calls placed.

## Parent release verification
Full suite907/907 passed across68 files; lint, typecheck and production build passed. Local real-PostgreSQL schema/rejected-release transaction regression passed and rolled back. Production canonical alias independently confirmed READY dpl_926iFFMAXVRf1i4X2gfxGGZdjgWp / https://crm-cu2jmtlnu-b-kellys-projects.vercel.app. First deploy returned Not authorized; normal CLI whoami verified identity, inspect verified previous alias, retry succeeded.
This release repairs SDK event routing/hangup handling and authoritative rejected-no-child recovery. It DOES NOT establish successful PSTN dialing: the prior provider rejection's code was discarded by old code. New safe code/status logging will identify a subsequent rejection. Handset audio and calling remain unverified. No existing lease was manually deleted by the parent; deployed recovery applies guarded cleanup on authenticated status read.

## Parent evidence

Intent `87d1f44c-149b-4880-89fb-c9f4a1676a9d` is bound, `parent_status` completed, `child_status` null, `dispatch_state` rejected, child control null, `finished_at` null, lease held. A parent GET of that persisted parent control returned `is_alive: false` and the stored leg and session. Signed webhooks for the session are `call.initiated`, the hangup command, and `call.hangup`. There is no child event. The parent has not cleared the lease. The screen is a missing no-child rejection release, not an open parent.

`call_intents_terminal_by_provider` allows `finished_at` only when a child control id and a terminal child status exist. A rejected dial has no child, so the lease cannot be released by setting `finished_at` or by inventing a child id.

## Defects this pass

1. `readTelnyxIntentStatus` called `releaseRejectedTelnyxLeases` without importing it. Reload and the reserved-lease read threw before they could return the row. Typecheck failed at `intent-status.ts`.
2. Hang up during pending connect took the new “no local call, reconcile” branch. It did not bump the generation or destroy the device, so the late `connect` completion was kept. Pending-connect Hang up, and End during pending connect, failed that way.
3. `trackCall` applied the current SDK state before any `VoiceCall` listener existed, so an already active or terminal leg was dropped. Replay now waits until the listener for that event is attached, and the same state is delivered once.

Installed `@telnyx/webrtc` 2.27.10 `hangup()` sets state `hangup` and then, after the BYE attempt, state `destroy`. `destroy` is only assigned inside that function. A destroy that follows hangup is the normal end. A destroy that does not follow hangup is still an error. Call updates arrive on the client `telnyx.notification` `callUpdate`, filtered by call identity. `Call.on` is not required.

A rejected `hangup()` promise sets `Hang up did not finish in this browser. Check server status before calling again.` and leaves the hold. Pending connect still destroys the device, changes generation, and disconnects the late call.

## Release rule

Owner-scoped delete of that intent’s lease only when the row is bound, `telnyx_dispatch_state` is `rejected`, child control and child status are null, `finished_at` is null, and parent status is terminal. Claimed, uncertain, and accepted rows are not deleted. Nothing is released by age. The same delete runs from status read (reload) and from reconcile. `finished_at` stays null. The client treats that shape as terminal for wrap-up and does not auto-advance, because there is no child leg.

`tests/local-db/telnyx-schema.integration.ts` checks this inside the existing review-SQL transaction: setting `finished_at` without a child fails the constraint, the rejected predicate removes one lease, and the same statement removes nothing after the row is changed to claimed. The transaction rolls back. This worker did not run that file.

## PSTN rejection

Not fixed, and not claimed fixed. Official Dial docs describe `connection_id` as the Call Control App id, and error `10015` is “Invalid value for connection_id (Call Control App ID)”. The WebRTC outbound-dialer guide also shows `POST /calls` with `YOUR_CONNECTION_ID` after a SIP credential park. This account has no Call Control apps. The runtime still sends the existing credential connection id. No app was created and that id was not changed. `commands.ts` now keeps only an allowlisted 4–6 digit `errors[0].code` and the HTTP status on the error and in one log line. Response bodies, phones, headers, and tokens are not stored.

## Commands

```bash
npx vitest run tests/browser-dialer.test.ts tests/browser-dialer-ui.test.tsx tests/sequential-dialer-ui.test.tsx tests/telnyx-call-flow.test.ts tests/telnyx-corrections.test.ts tests/telnyx-browser.test.ts tests/telnyx-rejected-release.test.ts tests/dialer-stuck-recovery.test.ts --reporter=dot
npx eslint src/lib/telnyx/intent-status.ts src/lib/telnyx/call-lifecycle.ts src/lib/telnyx/commands.ts src/lib/telnyx/config.ts src/lib/telnyx/voice-webhook.ts src/components/dialer/telnyx-sdk-adapter.ts src/components/dialer/browser-dialer.ts tests/telnyx-browser.test.ts tests/browser-dialer.test.ts tests/telnyx-call-flow.test.ts tests/local-db/telnyx-schema.integration.ts tests/telnyx-rejected-release.test.ts --max-warnings 0
npx tsc --noEmit --incremental false --pretty false
```

119 tests passed. ESLint and `tsc` exited 0. Full suite, build, deploy, and the local rollback test are for the parent.

## Changed files

- `src/lib/telnyx/call-lifecycle.ts`
- `src/lib/telnyx/intent-status.ts`
- `src/lib/telnyx/commands.ts`
- `src/lib/telnyx/config.ts`
- `src/lib/telnyx/voice-webhook.ts`
- `src/components/dialer/browser-dialer.ts`
- `src/components/dialer/telnyx-sdk-adapter.ts`
- `tests/telnyx-rejected-release.test.ts`
- `tests/telnyx-browser.test.ts`
- `tests/telnyx-call-flow.test.ts`
- `tests/browser-dialer.test.ts`
- `tests/dialer-stuck-recovery.test.ts`
- `tests/local-db/telnyx-schema.integration.ts`
- `docs/HANGUP_RELOAD_REPAIR_REPORT.md`
