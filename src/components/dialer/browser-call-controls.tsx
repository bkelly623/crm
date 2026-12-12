"use client";
import type { RefObject } from "react";
import type { BrowserDialer } from "./browser-dialer";
import { filterControl } from "@/components/leads/organizer-select";
const labels: Record<string, string> = {
  recovering: "Checking previous call…", review: "Review mode — browser audio not prepared", ready: "Browser audio prepared",
  dialing: "Connecting browser — recipient not yet confirmed", ringing: "Recipient ringing", connected: "Recipient connected",
  reconciling: "Reconciling — queue held until server confirmation", wrapup: "Call settled by server — complete your wrap-up",
};
export function BrowserCallControls({ voice, controller, disabled, sessionActive = false, prepareOnCall = false, recordable = false }: { voice: BrowserDialer["snapshot"]; controller: RefObject<BrowserDialer | null>; disabled: boolean; sessionActive?: boolean; prepareOnCall?: boolean; recordable?: boolean }) {
  const button = filterControl + " min-h-[48px]";
  return <section aria-label="Browser calling" className="min-w-0 space-y-3 rounded-xl border border-border bg-surface p-4">
    <p aria-live="polite">{voice.error.startsWith("The call did not start") ? "The call did not start. Complete wrap-up before calling again." : sessionActive && voice.phase === "wrapup" ? "Call settled — saving any edits and loading the next lead" : labels[voice.phase]}</p>
    {voice.locked && voice.phase !== "connected" && voice.phase !== "wrapup" && (voice.phase === "dialing" || voice.phase === "ringing" || voice.browserLegActive) && <p>Calling / waiting for answer</p>}
    {voice.localTone && <p>Local calling tone. This is not provider-confirmed ringing.</p>}
    {voice.localToneBlocked && <p role="alert">Browser suspended the calling tone; automatic recovery does not redial the call.</p>}
    {voice.pollingPaused && voice.locked && <p className="text-sm">Automatic status checks paused after the bounded check window. Use Check server status{voice.recoveryHeld && !voice.hasCall && voice.phase === "reconciling" && !sessionActive ? " or End previous call" : ""}; this never redials or releases a hold without server proof.</p>}
    {voice.readUncertain && voice.locked && !voice.error && <p role="status" className="text-sm">Server status check failed. Checking again automatically; the next call waits for server confirmation. This does not redial.</p>}
    {voice.error && <p role="alert">{voice.error}</p>}
    {voice.remoteAudio === "playing" && <p className="text-sm">Browser audio playback enabled. This does not confirm incoming sound.</p>}
    {voice.remoteAudio === "blocked" && <>
      <p role="alert">Browser blocked call audio. Tap Enable call audio. This does not redial.</p>
      <button className={button} onClick={() => void controller.current?.enableRemoteAudio()}>Enable call audio</button>
    </>}
    {!voice.locked && !sessionActive && <>
      <p className="text-sm">Keep this HTTPS page open in Android Chrome. Allow microphone access; check audio volume. Screen lock, app switching and cellular calls can interrupt audio. No automatic redial.</p>
      {!prepareOnCall && <button className={button} disabled={disabled || voice.preparing} onClick={() => { controller.current?.unlockAudio(); void controller.current?.prepare(); }}>{voice.preparing ? "Preparing microphone…" : "Prepare browser calling"}</button>}
      {prepareOnCall && <p className="text-sm">{voice.preparing ? "Preparing microphone…" : "Call asks for the microphone only if this browser has not already allowed it."}</p>}
    </>}
    {voice.locked && <>
      {sessionActive ? <p className="text-sm">Session active. Hang up ends only this call; the next call waits for both call legs to end, server release and any disposition save, with no added delay. End session stops calling.</p> : voice.error.startsWith("Call state uncertain") ? <p className="text-sm">Press Check server status. Start stays off until the server proves this call is finished. Do not dial again.</p> : <p className="text-sm">Lead, list and caller ID are held. Browser disconnect does not end the server call. If this is a recovered call, audio cannot be reattached; wait for completion, then check server status. Do not start another call.</p>}
      <button className={button} disabled={voice.checking} onClick={() => void controller.current?.reconcile()}>Check server status</button>
      {!sessionActive && voice.phase === "wrapup" && <button className={button} disabled={disabled} onClick={() => controller.current?.wrapUp()}>Complete wrap-up</button>}
    </>}
    {voice.locked && !voice.hasCall && !sessionActive && voice.recoveryHeld && voice.phase === "reconciling" && <>
      <p className="text-sm">The server has not proven the previous call ended. End previous call asks the provider to hang up only that call&apos;s stored legs, then waits for proof. It never dials.</p>
      <button className={button + " border-red-600 text-red-700"} onClick={() => controller.current?.hangUp()}>End previous call</button>
    </>}
    {voice.locked && !voice.hasCall && voice.phase === "dialing" && <button className={button + " border-red-600 text-red-700"} onClick={() => controller.current?.hangUp()}>Hang up</button>}
    {voice.hasCall && <div className="sticky bottom-2 z-10 space-y-3 rounded-xl border border-border bg-surface p-3">
      <div className="grid grid-cols-2 gap-3">
        <button className={button} aria-pressed={voice.muted} onClick={() => controller.current?.mute()}>{voice.muted ? "Unmute" : "Mute"}</button>
        <button className={button + " border-red-600 text-red-700"} onClick={() => controller.current?.hangUp()}>Hang up</button>
      </div>
      <div className="grid grid-cols-3 gap-2" aria-label="Touch tone keypad">
        {"123456789*0#".split("").map(digit => <button key={digit} className={button} aria-label={`DTMF ${digit}`} onClick={() => controller.current?.digits(digit)}>{digit}</button>)}
      </div>
    </div>}
    <p className="text-sm">{recordable ? "Calls start unrecorded; recording begins only when you press Record." : "Recording off."} Calling requires server authorization.</p>
  </section>;
}
