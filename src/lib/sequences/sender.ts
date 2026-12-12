// Transport boundary. The Zoho adapter (src/lib/zoho/sender.ts) implements EmailSender.
// "accepted" requires a provider message id; anything uncertain is "unknown" and held.
// "not_sent" means the provider definitely did not take the message (auth, rate limit,
// sender mismatch); the ledger claim is released and the step stays due.
export type OutboundEmail = { to: string; subject: string; text: string; idempotencyKey: string };
export type SendOutcome =
  | { kind: "accepted"; providerMessageId: string }
  | { kind: "rejected"; code: string }
  | { kind: "unknown" }
  | { kind: "not_sent"; reason: string };
export type SenderIdentity = {
  senderName: string; companyName: string; website: string; senderEmail: string;
  signaturePhone: string | null; postalAddress: string | null; demoPhone: string | null;
};
// Called by the transport after the access token is ready and immediately before the provider request.
// A non-null reason means do not send.
export type PreTransportGuard = () => Promise<string | null>;
export interface EmailSender {
  identity: SenderIdentity;
  send(message: OutboundEmail, guard: PreTransportGuard): Promise<SendOutcome>;
}

export const mergeValues = (identity: SenderIdentity, lead: { first_name: string; business_name: string | null | undefined }) => ({
  ...lead,
  sender_name: identity.senderName, company_name: identity.companyName, website: identity.website,
  sender_email: identity.senderEmail, signature_phone: identity.signaturePhone, postal_address: identity.postalAddress, demo_phone: identity.demoPhone,
});
