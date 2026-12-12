import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

// US data center, fixed. Values from the Zoho callback (location, accounts-server)
// are checked against these and never used to build requests.
export const ZOHO_ACCOUNTS = "https://accounts.zoho.com";
export const ZOHO_MAIL_API = "https://mail.zoho.com";
export const ZOHO_REGION = "us";
// Read the account (mailbox verification), create messages (send), read messages and list folders
// (reply/bounce detection must name each folder: https://www.zoho.com/mail/help/api/get-all-folder-details.html).
export const ZOHO_SCOPES = ["ZohoMail.accounts.READ", "ZohoMail.messages.CREATE", "ZohoMail.messages.READ", "ZohoMail.folders.READ"] as const;
export const FOLDER_SCOPE = "ZohoMail.folders.READ";
export const ZOHO_CALLBACK_PATH = "/api/integrations/zoho/callback";

// Operator setup (environment): origin, encryption key, sender mailbox.
// OAuth client credentials are entered by an admin in the CRM (see client.ts).
export type ZohoBase = { origin: string; redirectUri: string; key: Buffer; sender: string };
export type ZohoClient = { clientId: string; clientSecret: string; source: "crm" | "env"; fingerprint: string };
export type ZohoGate = { baseUrl: boolean; encryptionKey: boolean; sender: boolean };

function canonicalOrigin(value: string | undefined) {
  if (!value || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || (value !== url.origin && value !== url.origin + "/")) return null;
    return url.origin;
  } catch { return null; }
}

function encryptionKey(value: string | undefined) {
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, "base64");
  return key.length === 32 ? key : null;
}

export const validClientId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._-]{1,200}$/.test(value);
export const validClientSecret = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,200}$/.test(value);
const mailbox = (value: string | undefined) => (value && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(value) ? value : null);

export function zohoBase(env: NodeJS.ProcessEnv = process.env): { base: ZohoBase | null; gate: ZohoGate; origin: string | null } {
  const origin = canonicalOrigin(env.ZOHO_OAUTH_BASE_URL);
  const key = encryptionKey(env.ZOHO_TOKEN_ENCRYPTION_KEY);
  const sender = mailbox(env.ZOHO_MAIL_SENDER);
  const gate = { baseUrl: !!origin, encryptionKey: !!key, sender: !!sender };
  const base = origin && key && sender ? { origin, redirectUri: origin + ZOHO_CALLBACK_PATH, key, sender } : null;
  return { base, gate, origin };
}

// Operator fallback, used only when the CRM has never stored credentials.
export function envClient(env: NodeJS.ProcessEnv = process.env) {
  return validClientId(env.ZOHO_CLIENT_ID) && validClientSecret(env.ZOHO_CLIENT_SECRET)
    ? { clientId: env.ZOHO_CLIENT_ID, clientSecret: env.ZOHO_CLIENT_SECRET } : null;
}

// Keyed so the stored value reveals nothing about the secret. Any credential change changes it.
export const clientFingerprint = (key: Buffer, clientId: string, clientSecret: string) =>
  createHmac("sha256", key).update(`zoho-client\0${clientId}\0${clientSecret}`).digest("hex");

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const randomToken = () => randomBytes(32).toString("base64url");

// AES-256-GCM with the field name as associated data, so sealed values cannot be swapped between columns.
export function seal(key: Buffer, plaintext: string, field: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`zoho:${field}`));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function unseal(key: Buffer, sealed: string, field: string) {
  const [version, iv, tag, body] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || body === undefined) throw new Error("Unsupported sealed value");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(`zoho:${field}`));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}
