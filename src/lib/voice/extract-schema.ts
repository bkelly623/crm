import { z } from "zod";

export const voiceExtractSchema = z.object({
  notes: z.string().optional(),
  followUpNote: z.string().optional(),
  followUpAt: z.string().optional(),
  summary: z.string().optional(),
});

export type VoiceExtract = z.infer<typeof voiceExtractSchema>;