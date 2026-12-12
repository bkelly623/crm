# Bluetooth audio handoff result

Session: `a8f2c41d-9e70-4b5a-8c3d-bt-audio-20261209`

Read-only root-cause investigation first. No dialer source fix shipped. No production/deploy/provider/credentials/real calls. Dirty tree otherwise preserved. Final acceptance still requires the user’s Android phone + Bluetooth headset; this VM has no Bluetooth hardware.

## Symptom

First local ring is heard on the Bluetooth headset; subsequent ringing in the same CRM session comes out of the phone. Reload / reopening the Vercel deployment does not restore headset ringing. This report does not treat that as stale cache or carrier without evidence.

## Exact evidence (source + installed SDK)

Installed SDK: `@telnyx/webrtc@2.27.10` (`package-lock.json`).

| Fact | Location |
|---|---|
| Preflight `getUserMedia({ audio: true })` then **stops all tracks** | `src/components/dialer/voice-sdk-adapter.ts` 7–10 |
| One persistent `AudioContext`; `wrapUp` does **not** close it; only `dispose` closes | `browser-dialer.ts` 132–138, 455–461, 675–679 |
| Local ringback = oscillators → `context.destination` (Web Audio), not the remote `<audio>` | `browser-dialer.ts` 189–198 |
| `start()` calls `beginRingback()` **before** intent POST and **before** `device.connect` / `newCall` | `browser-dialer.ts` 366–372 |
| Telnyx park call: `newCall({ audio: true, remoteElement, customHeaders })` — **no** `speakerId` | `telnyx-sdk-adapter.ts` 335–340 |
| Remote conversation path = per-call `HTMLAudioElement` + `play()` | `telnyx-sdk-adapter.ts` 36–51, 247–264 |
| No `setSinkId` / Bluetooth / audio-output selection anywhere under `src/` | ripgrep empty |
| SDK **does** expose `speakerId`, `setAudioOutDevice`, and internal `setSinkId` on media elements | `node_modules/@telnyx/webrtc` Call/interfaces; bundle uses `setSinkId` only for speaker device helper |
| SDK default call options include `audio: true` (boolean), not forced `deviceId: 'default'` in CRM’s `newCall` options | CRM adapter + SDK defaults |
| Sequential auto-next: `wrapUp()` then `start()` on the **same** dialer / same AudioContext | `sequential-session.ts` 87–94 |
| Gesture unlock must keep one context across automatic subsequent calls (documented product constraint) | `docs/NOV20_AUDIO_REPAIR_TASK.md`; `browser-dialer.ts` 140–142 |

## Call / audio sequence (serial session)

1. User tap → `unlockAudio()` creates/resumes one `AudioContext` (media-style Web Audio).
2. `prepare()` → short `getUserMedia({ audio: true })` → tracks stopped (permission only).
3. Call N `start()` → **local ringback starts immediately** on `AudioContext.destination`.
4. Intent issued → `newCall({ audio: true, remoteElement })` → SDK `getUserMedia` for live mic + peer connection (communication-style capture).
5. Hangup / wrap-up → remote element released; mic tracks end; **AudioContext kept**.
6. Call N+1 → new oscillators on the **same** `AudioContext.destination`, again before the next `newCall`.

So the first audible ring can play **before** the first live WebRTC mic session. Later rings play on the same Web Audio graph **after** at least one communication capture/session has run in the page.

Local generated ring and remote stream are **different sinks**: Web Audio destination vs HTMLMediaElement. `play()` success or RTP on the remote element does **not** prove headset routing of the ringback.

## Ranked hypotheses

| # | Hypothesis | Status |
|---|---|---|
| H1 | Dual sink + persistent AudioContext after WebRTC mic: Android leaves media/A2DP BT for first pre-mic ring, then sticks communication/phone route for later Web Audio rings | **Leading, unproven on device.** Mechanistically matches code order + symptom (“first BT, later phone”). Not reproducible in this VM. |
| H2 | Missing `setSinkId` / `speakerId` is the sole bug and wiring it would guarantee BT ringback | **Disproved as a safe fix.** Ringback does not use the remote element; SDK `setAudioOutDevice` targets media elements. Android Chrome BT sink enumeration/`setSinkId` is not established here; implementing it would be an unsupported fake guarantee for Web Audio ringback. |
| H3 | Preflight `getUserMedia` alone permanently forces phone speaker for all rings | **Weak / likely disproved by symptom.** Preflight runs **before** the first ring; user still hears first ring on BT. Longer-lived Telnyx capture (step 4) is the stronger switch candidate. |
| H4 | Forced `deviceId: 'default'` output constraint in CRM | **Disproved.** CRM passes `audio: true` only; no sink/default output constraints in `src/`. |
| H5 | Stale Vercel cache / wrong deployment | **No evidence.** User reports reload and reopening deployment no longer help; not investigated as cause. |
| H6 | Carrier / PSTN early media routing the ring | **Disproved for local ring UI.** Ringback is CRM Web Audio; provider early media is not bridged before answer (existing dialer design). |
| H7 | Recreate `AudioContext` every call to “reset” route | **Unsafe speculation.** Conflicts with documented one-gesture unlock for auto-next sequential calls; may silence later rings under autoplay policy. Not implemented. |

**Proven in tests (architecture only):** preflight stop-tracks; ringback → `destination` before `newCall`; no `speakerId`; same context reused after `wrapUp` + second `start`.

**Not proven:** actual Bluetooth SCO/A2DP mode, earpiece vs speakerphone, or that H1 is the live OS cause.

## Why no safe dialer fix

No deterministic app logic bug that wrongly forces the phone speaker was reproduced. The product intentionally:

- keeps one unlocked `AudioContext` for serial calls, and
- plays ring on Web Audio while call media uses a separate `<audio>` element.

Changing that without Android+headset proof risks breaking tone unlock, sequential auto-next, mic cleanup, or claiming a sink API Android does not honor for this path. Allowed files were therefore **not** edited for a speculative repair.

## Changed files

- `tests/bluetooth-audio-route.test.tsx` (new architectural regression)
- `BLUETOOTH-AUDIO-HANDOFF-RESULT.md` (this report)

No changes under `src/components/dialer/`.

## Executed tests

```bash
npx vitest run tests/bluetooth-audio-route.test.tsx
# 2 passed

npx vitest run \
  tests/bluetooth-audio-route.test.tsx \
  tests/telnyx-ringback.test.tsx \
  tests/telnyx-remote-audio.test.tsx \
  tests/auto-tone-unlock.test.tsx
# bluetooth + ringback + remote-audio + auto-tone-unlock: prior full run 16/17 then bluetooth fixed; bluetooth alone 2/2
```

Repro for the architectural lock (not headset acceptance):

```bash
npx vitest run tests/bluetooth-audio-route.test.tsx
```

## Browser / hardware acceptance gap

- No Bluetooth hardware on the test VM.
- jsdom cannot observe output device, audio mode, or headset vs phone.
- Headless Chrome without a paired headset cannot validate H1.
- Acceptance remains: user’s Android Chrome + headset, multi-call sequential/manual session, listen to ring 1 vs ring 2+.

## Minimal targeted diagnostics (root not observable server-side)

Existing `dialer_diagnostic` schema has **no** output-route fields (`src/lib/dialer/diagnostic-schema.ts`). Server logs cannot see Bluetooth.

Exact need **outside** the currently allowed dialer-only edit set if parent authorizes later:

1. `src/lib/dialer/diagnostic-schema.ts` + `src/app/api/dialer/diagnostics/route.ts` — optional bounded fields only, e.g. `toneSink: "webaudio-destination"`, `audioContextReuse: boolean`, `sdkSpeakerIdSet: boolean` (never raw device labels/ids that identify hardware).
2. Emit on `beginRingback` / first `newCall` from `browser-dialer.ts` / adapter.

Still **cannot** claim headset routing from those booleans. Do not log device labels, sink ids, or phone numbers. Do not treat `remoteAudio=playing` or RTP as headset proof.

## Blockers

- No Android + Bluetooth acceptance environment in this session.
- No supported CRM API that reports OS audio route.
- Safe speaker selection / AudioContext reset not evidenced; speculative fixes withheld.
