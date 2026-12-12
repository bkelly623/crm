# Dialer mode split

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. Local source and tests only. No deploy, no commit, no live call.

## Source evidence

`DialerPanel` treated `?leadId=` as `oneOff` and still constructed `SequentialSession`. Start, Next, and Save & Next were disabled whenever `oneOff` was true. That is why a lead link left the named-list screen looking like a session that could not start. This does not explain every runtime audio failure.

## Split

- `/dashboard/dialer` is the sequential list only: list and caller selection, Start, Pause, End, Hang up, inline notes, no added inter-call delay. Telnyx stays on `voiceProvider()` and `useBrowserDialer`. No `SequentialSession` behavior was reverted to Twilio.
- `/dashboard/call/[id]` is a separate `SingleLeadCall`. It uses the same browser controller and provider adapter. It does not construct `SequentialSession`, does not request `/api/dialer/next-lead`, and does not render Start, Pause, End, or Save & Next.
- `CallLeadLink` navigates to `/dashboard/call/[id]` and does not set `crm.placeLead`. A leftover flag is removed on the single page and does not dial.
- A valid `/dashboard/dialer?leadId=` redirects to `/dashboard/call/[id]` after the existing lead-id check. An invalid query stays on the list dialer with Start still available.
- Mode links are plain navigation. They do not call hang up or a lease release. Each page owns its own controller. Leaving a page still runs the existing local `dispose` (device teardown). That path does not release a server lease. It is not a tested live-audio handoff.

## Parent release verification

Parent independently verified 888/888 tests passing and local Next production build success. Reviewed sequential-panel diff against committed baseline: only provider prop/wiring and explicit void on Save & Next remain; individual-mode state and controls removed. Vercel production build passed. Independently inspected canonical alias resolving to READY `dpl_DRi7KYJb3Jj2enMhN8LwiarywfYZ` / `https://crm-mof1a1bga-b-kellys-projects.vercel.app`, both canonical aliases present. Anonymous readback: both dashboard paths 307 to login; inventory API 401. No real call, provider/env/DB changes, or phone audio verification. User explicitly will test normal lead. Previous source-only header describes worker phase, superseded by this parent release.

## Not accepted

Tests exercise rendered components and mocks. They are not a real-phone acceptance. The user will place the real call.
