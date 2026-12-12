# Hang up progression restoration release

Baseline inspected:2e06f7a (no added delay),d32b898 (recipient failure continuation),cd415aa (normal Hang up). These are Twilio-era source baselines, not independently proven last successful handset calls. No wholesale rollback: current Telnyx infrastructure and separate manual/sequential routes retained.

Observed latest failure intent d917b5f7-beca-46dc-aa00-9b93b107bd77: accepted dispatch, canceled parent/completed child, finished. Generic canceled-parent predicate paused sequential calling even after explicit local Hang up. Current controller now records per-intent/generation Hang up provenance before disconnect, waits for successful local disconnect plus both-terminal authoritative release, and permits that expected canceled parent only. Canceled intent/child, failed parent, missing proof and SDK failures remain conservative. Pending hangup bounded8sec; rejection/timeout prevents next. Provenance reset on new calls/wrapup/recovery/interruption/disposal. Manual route remains manual. Ringback now440+480Hz2sec-on4sec-off, explicitly local tone, never proof recipient ringing.

Worker interrupted twice: timeout, then network retry/disk-full. Parent checked partial source and reran focused84 tests (pass), full932 tests across71 files (pass). Fixed test fixture disconnect return annotation to allow Promise per actual interface after typecheck caught two errors. Lint/typecheck/build then passed.

Initial deployment Not authorized; normal CLI whoami/inspect succeeded, supported retry succeeded. Independent canonical alias GET through CLI inspect confirms READY dpl_F85HA2L4mhijVab7zm51hZLmdCgE, https://crm-r54rz4jwj-b-kellys-projects.vercel.app, canonical https://crm-sepia-xi.vercel.app.

No production/provider/database edits beyond source deployment. No calls placed. Tests include rendered Hang up/canceled-parent continuation, automatic polling, pending/rejected/time-out teardown. Physical Android two-way audio and actual automatic progression remain unverified. Do not claim fully working. Disk initially100% now95%5.6GBfree at resumption; parent did not delete data to free it.
