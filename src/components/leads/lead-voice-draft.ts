import type { VoiceFieldSnapshot, VoiceNoteResult } from "@/components/voice/voice-note-button";

export type FollowUpDraft = { note: string; due: string };

export const emptyFollowUpDraft = (): FollowUpDraft => ({ note: "", due: "" });

export function leadVoiceSnapshot(callNotes: string, followUp: FollowUpDraft): VoiceFieldSnapshot {
  return { callNotes, followUpNote: followUp.note, followUpDue: followUp.due };
}

/** Map voice transcription patches into lead workspace drafts (no persistence). */
export function applyLeadVoicePatch(
  patch: VoiceNoteResult,
  apply: {
    setCallNotes?: (value: string) => void;
    setFollowUp?: (next: Partial<FollowUpDraft>) => void;
    clearStatus?: () => void;
  },
) {
  if (patch.notes !== undefined) {
    apply.setCallNotes?.(patch.notes);
    apply.clearStatus?.();
  }
  if (patch.followUpNote !== undefined) {
    apply.setFollowUp?.({ note: patch.followUpNote });
    apply.clearStatus?.();
  }
  if (patch.followUpAt !== undefined) apply.setFollowUp?.({ due: patch.followUpAt });
}