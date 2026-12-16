# Lead voice parity — release

Production canonical https://crm-sepia-xi.vercel.app independently read back READY at dpl_68KnV23MpuapKAd9VZFiqjmh6Ho9 (immutable crm-bhmlfbjv2-b-kellys-projects.vercel.app).

LeadWorkspace now uses one existing Speak control to append notes and populate follow-up note/date drafts. Manual date selection, existing Save lead/Add follow-up and combined Undo remain. Compact individual-call Edit/Add notes also exposes notes-only Speak. No auto-save or call-control changes.

Parent reviewed worker changes and required delayed voice response/cross-lead safety, latest typed-note preservation, follow-up save race protection, navigation dirty-state and reset tests. Parent additionally keyed VoiceNoteButton to lead ID. Shared transcription API, provider configuration and schema untouched.

Verification: full suite 1343 passed, 1 skipped (130 files); typecheck, lint and local build passed. After final key change targeted16 tests and typecheck passed; production build passed. First cloud build failed in next/font fetch; clean-cache supported retry succeeded without source/font changes. Canonical login200, lead path redirects anonymous visitor to login, unsupported voice endpoint GET405.

Signed-in production browser and physical microphone acceptance remain unverified: browser has no authorized login and vault is empty. Automated voice/media/API tests use controlled mocks; no real leads, follow-ups, calls or messages were created during QA. Do not conflate deployed source with physical-phone acceptance.
