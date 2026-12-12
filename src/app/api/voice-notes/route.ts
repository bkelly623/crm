import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { voiceExtractSchema } from "@/lib/voice/extract-schema";
import {
  ensureDefaultFollowUpTime,
  resolveRelativeFollowUpAt,
  validateFollowUpAt,
} from "@/lib/voice/follow-up-datetime";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BYTES = 15 * 1024 * 1024;
const AUDIO_TYPES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-m4a",
  "audio/m4a",
  "video/mp4",
]);

async function transcribe(buffer: Buffer, mimeType: string, apiKey: string): Promise<string> {
  const tryModel = async (model: string) => {
    const body = new FormData();
    const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });
    body.append("file", blob, mimeType.includes("mp4") ? "note.m4a" : "note.webm");
    body.append("model", model);
    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body,
    });
    if (!response.ok) throw new Error(`transcribe:${model}:${response.status}`);
    const json = (await response.json()) as { text?: string };
    if (!json.text?.trim()) throw new Error("empty transcript");
    return json.text.trim();
  };
  try {
    return await tryModel("gpt-4o-mini-transcribe");
  } catch {
    return await tryModel("whisper-1");
  }
}

function buildExtractPrompt(transcript: string, ctx: { timeZone: string; nowLocal: string; leadId?: string; businessName?: string }) {
  const context = [
    ctx.businessName ? `Business: ${ctx.businessName}` : "",
    ctx.leadId ? `Lead id: ${ctx.leadId}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return `You extract CRM call notes from a salesperson's voice memo.

Timezone: ${ctx.timeZone}
Current local device time (no offset): ${ctx.nowLocal}
${context ? `${context}\n` : ""}
Transcript:
"""
${transcript}
"""

Rules:
- Clean filler words but keep facts, names, prices, objections verbatim when spoken.
- Never invent details not in the transcript.
- Phrases like "put this in notes", "add a follow up" are instructions, not note content.
- If they want the same content in notes and follow-up, set both notes and followUpNote.
- followUpAt must be a device-local datetime string YYYY-MM-DDTHH:mm (24h) in the given timezone, resolved from relative phrases using the current local time.
- If only a calendar date is mentioned with no time, use 10:00.
- "tomorrow afternoon" => 14:00; "morning" => 10:00.
- If no follow-up is requested, omit followUpNote and followUpAt.
- summary: short human line for UI (what was filled).

Respond JSON only with keys: notes, followUpNote, followUpAt, summary (all optional strings).`;
}

async function extractFields(
  transcript: string,
  ctx: { timeZone: string; nowLocal: string; leadId?: string; businessName?: string },
  apiKey: string,
) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: buildExtractPrompt(transcript, ctx) }],
      temperature: 0.2,
    }),
  });
  if (!response.ok) throw new Error(`extract:${response.status}`);
  const json = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const content = json.choices?.[0]?.message?.content;
  if (!content) throw new Error("empty extract");
  const parsed = voiceExtractSchema.safeParse(JSON.parse(content));
  if (!parsed.success) throw new Error("invalid extract json");
  return parsed.data;
}

export async function POST(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Voice notes are not configured." }, { status: 503 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
  }

  const file = form.get("audio");
  if (!(file instanceof Blob)) return NextResponse.json({ error: "Audio file required" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "Audio file too large" }, { status: 413 });

  const mimeType = (file.type || "audio/webm").split(";")[0].toLowerCase();
  if (!AUDIO_TYPES.has(mimeType)) return NextResponse.json({ error: "Unsupported audio type" }, { status: 415 });

  const timeZone = String(form.get("timezone") ?? "").trim() || "UTC";
  const nowLocal = String(form.get("nowLocal") ?? "").trim();
  const leadId = String(form.get("leadId") ?? "").trim() || undefined;
  const businessName = String(form.get("businessName") ?? "").trim() || undefined;

  if (!nowLocal) return NextResponse.json({ error: "nowLocal required" }, { status: 400 });

  const buffer = Buffer.from(await file.arrayBuffer());

  let transcript: string;
  try {
    transcript = await transcribe(buffer, mimeType, apiKey);
  } catch {
    return NextResponse.json({ error: "Could not transcribe audio. Try again or type your notes." }, { status: 502 });
  }

  let warning: string | undefined;
  let notes: string | undefined;
  let followUpNote: string | undefined;
  let followUpAt: string | undefined;
  let summary: string | undefined;

  try {
    const extracted = await extractFields(transcript, { timeZone, nowLocal, leadId, businessName }, apiKey);
    notes = extracted.notes?.trim() || undefined;
    followUpNote = extracted.followUpNote?.trim() || undefined;
    summary = extracted.summary?.trim() || undefined;

    let candidate = extracted.followUpAt?.trim();
    if (!candidate && (followUpNote || /follow[\s-]?up|call (?:them )?back|next (?:monday|tuesday|wednesday|thursday|friday)/i.test(transcript))) {
      candidate = resolveRelativeFollowUpAt(`${transcript} ${followUpNote ?? ""}`, nowLocal, timeZone) ?? undefined;
    }
    if (candidate) {
      candidate = ensureDefaultFollowUpTime(candidate);
      const valid = validateFollowUpAt(candidate, nowLocal);
      if (valid.ok) followUpAt = valid.value;
      else warning = valid.warning;
    }
  } catch {
    notes = transcript;
    summary = "Filled from voice: raw transcript in notes (could not parse follow-up). Review, then save.";
    warning = warning ?? "Could not parse structured fields; raw transcript added to notes.";
  }

  if (!summary) {
    const parts: string[] = [];
    if (notes) parts.push("notes");
    if (followUpNote || followUpAt) parts.push("follow-up");
    summary =
      parts.length > 0
        ? `Filled from voice: ${parts.join(" + ")}. Review, then save.`
        : "Voice captured; nothing to fill. Review, then save.";
  }

  return NextResponse.json({
    transcript,
    notes,
    followUpNote,
    followUpAt,
    summary,
    warning,
  });
}