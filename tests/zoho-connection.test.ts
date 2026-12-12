import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { ZOHO_SCOPES, clientFingerprint, envClient, seal, unseal, zohoBase } from "@/lib/zoho/config";

const key = randomBytes(32).toString("base64");
const env = (extra: Record<string, string> = {}) => ({
  ZOHO_OAUTH_BASE_URL: "https://crm-sepia-xi.vercel.app", ZOHO_TOKEN_ENCRYPTION_KEY: key, ZOHO_MAIL_SENDER: "brendan@get247roi.com", ...extra,
}) as unknown as NodeJS.ProcessEnv;

describe("zoho config", () => {
  it("operator setup fails closed on any missing or non-canonical setting; client credentials are separate", () => {
    expect(zohoBase(env()).base).toMatchObject({ redirectUri: "https://crm-sepia-xi.vercel.app/api/integrations/zoho/callback", sender: "brendan@get247roi.com" });
    expect(zohoBase(env({ ZOHO_OAUTH_BASE_URL: "https://crm-sepia-xi.vercel.app/" })).base?.origin).toBe("https://crm-sepia-xi.vercel.app");
    const bad: Record<string, string>[] = [
      { ZOHO_OAUTH_BASE_URL: "http://crm-sepia-xi.vercel.app" }, { ZOHO_OAUTH_BASE_URL: "https://crm-sepia-xi.vercel.app/app" },
      { ZOHO_OAUTH_BASE_URL: "https://u:p@crm-sepia-xi.vercel.app" }, { ZOHO_OAUTH_BASE_URL: "https://CRM-sepia-xi.vercel.app" },
      { ZOHO_TOKEN_ENCRYPTION_KEY: "" }, { ZOHO_TOKEN_ENCRYPTION_KEY: randomBytes(16).toString("base64") },
      { ZOHO_MAIL_SENDER: "" }, { ZOHO_MAIL_SENDER: "Brendan@get247roi.com" },
    ];
    for (const b of bad) expect(zohoBase(env(b)).base).toBeNull();
    expect(zohoBase(env({ ZOHO_TOKEN_ENCRYPTION_KEY: "" })).origin).toBe("https://crm-sepia-xi.vercel.app");
    expect(zohoBase({} as NodeJS.ProcessEnv).gate).toEqual({ baseUrl: false, encryptionKey: false, sender: false });
    expect(envClient(env())).toBeNull();
    expect(envClient(env({ ZOHO_CLIENT_ID: "1000.A", ZOHO_CLIENT_SECRET: "has space" }))).toBeNull();
    expect(envClient(env({ ZOHO_CLIENT_ID: "1000.A", ZOHO_CLIENT_SECRET: "s3cret!" }))).toEqual({ clientId: "1000.A", clientSecret: "s3cret!" });
  });

  it("client fingerprint is keyed and changes with any credential change", () => {
    const k = Buffer.from(key, "base64");
    const f = clientFingerprint(k, "1000.A", "secret");
    expect(f).toMatch(/^[0-9a-f]{64}$/);
    expect(clientFingerprint(k, "1000.A", "secret")).toBe(f);
    expect(clientFingerprint(k, "1000.A", "secret2")).not.toBe(f);
    expect(clientFingerprint(k, "1000.B", "secret")).not.toBe(f);
    expect(clientFingerprint(randomBytes(32), "1000.A", "secret")).not.toBe(f);
  });

  it("requests only read-account, create-message, read-message and read-folder scopes", () => {
    expect([...ZOHO_SCOPES]).toEqual(["ZohoMail.accounts.READ", "ZohoMail.messages.CREATE", "ZohoMail.messages.READ", "ZohoMail.folders.READ"]);
    expect(ZOHO_SCOPES.some((s) => /ALL|DELETE|UPDATE|organization|partner/i.test(s))).toBe(false);
  });

  it("seals with AES-GCM bound to the column; tampering, wrong key or swapping fails", () => {
    const k = Buffer.from(key, "base64");
    const sealed = seal(k, "1000.token", "client_secret");
    expect(sealed).not.toContain("1000.token");
    expect(seal(k, "1000.token", "client_secret")).not.toBe(sealed);
    expect(unseal(k, sealed, "client_secret")).toBe("1000.token");
    expect(() => unseal(k, sealed, "refresh_token")).toThrow();
    expect(() => unseal(randomBytes(32), sealed, "client_secret")).toThrow();
    const parts = sealed.split(".");
    parts[3] = Buffer.from("x" + Buffer.from(parts[3], "base64url").toString("latin1"), "latin1").toString("base64url");
    expect(() => unseal(k, parts.join("."), "client_secret")).toThrow();
  });
});
