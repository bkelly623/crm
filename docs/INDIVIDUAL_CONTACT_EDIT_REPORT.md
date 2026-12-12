# Individual contact editing release

Root cause: `/dashboard/call/[id]` mounts SingleLeadCall, whose Lead interface and UI only displayed contact fields; the full `/dashboard/leads/[id]` workspace already had editing and follow-ups. Added independent embedded LeadWorkspace loader to individual call screen with authenticated currentUserId from server page. Existing lead access and task ownership API checks retained. Contact fields, disposition, notes, tags/lists, follow-up creation/completion available without dialing. Explicit full-lead/history link.

Contact save sends only changed fields, retains errors/drafts, has 12-second timeout and GET readback confirmation when embedded. Successful save refreshes displayed lead/call eligibility without remounting voice controller. Unsaved editor unload warning added. Existing unrelated dirty work preserved.

Verification: 115 test files / 1231 tests passed; full typecheck passed; scoped lint passed; Vercel production build lint/types passed. Regression tests cover persisted name/email/notes, create/complete follow-up, wrong-lead access guard, failed readback retaining draft, no dialer requests from editor. Existing individual-call and manual-note regressions pass. Cursor unavailable due authentication, no paid fallback used.

Deployed dpl_43pBKvF4gfpp4nnXo2riyHGkia5c; independent Vercel inspect confirms READY, production aliases crm-sepia-xi.vercel.app and crm-b-kellys-projects.vercel.app. Authenticated production browser save NOT verified: browser redirects to login and vault has no saved login. No real lead data modified, calls placed or messages sent for verification.
