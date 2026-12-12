# Remote-audio production release

Installed SDK inspection and source review corroborate missing remoteElement: remote streams had no media sink. Worker added mounted per-call audio passed to newCall, playback status and Enable call audio gesture retry shared by separate routes.

Parent review added two initially failing regressions: media attaches after last callUpdate (metadata/canplay must trigger playback detection), and remote-party terminal events remove audio. Both fixed; explicit disconnect removes media listeners.

Full suite 920/920 across69 files, lint, typecheck and production build passed. Vercel canonical https://crm-sepia-xi.vercel.app independently inspected READY: dpl_6Uf1chDhCnJymMZgpdMU9MR3QPY4, https://crm-iihjxnpex-b-kellys-projects.vercel.app.

No calls placed. Tests use synthetic SDK/media fixtures, not audible media or physical Android. Real two-way audio and handset autoplay acceptance remain unverified. Do not characterize this deployment as end-to-end fixed. Provider answered/bridged events prove signaling only, including voicemail possibilities.
