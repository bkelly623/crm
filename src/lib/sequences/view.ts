import { NextResponse } from "next/server";
import type { Enrollment } from "./store";

export const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
export const unavailable = () => json({ error: "Email sequences are not set up yet." }, 503);
export function sameSite(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}

// For actions that can send email: Origin must be present and match; cross-site fetches are refused.
export function strictSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  const site = request.headers.get("sec-fetch-site");
  if (!origin || !host || (site !== null && site !== "same-origin")) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

// Delivery is reported separately from enrollment. Next due is shown only when a
// sender is connected and the enrollment can actually be sent.
export type Delivery = "pending_setup" | "awaiting_activation" | "scheduled" | "held_unknown_outcome" | "not_scheduled";
export function enrollmentView(e: Enrollment, lead: { businessName: string; contactName: string | null }, senderConfigured: boolean) {
  const held = e.lastSendState === "unknown" || e.lastSendState === "claimed";
  const delivery: Delivery = e.state !== "active" ? "not_scheduled" : held ? "held_unknown_outcome" : !senderConfigured ? "pending_setup" : !e.activatedAt ? "awaiting_activation" : e.nextDueAt ? "scheduled" : "not_scheduled";
  return {
    id: e.id, leadId: e.leadId, businessName: lead.businessName, contactName: lead.contactName, email: e.recipient,
    state: e.state, stopReason: e.stopReason, version: e.version,
    currentStep: Math.min(e.nextStep + 1, e.totalSteps), totalSteps: e.totalSteps, stepsSent: e.nextStep,
    lastSentAt: e.lastSentAt, delivery, nextDueAt: delivery === "scheduled" ? e.nextDueAt : null,
  };
}
export type EnrollmentView = ReturnType<typeof enrollmentView>;
