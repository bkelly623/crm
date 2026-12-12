import { getCurrentProfile } from "@/lib/auth";
import { ZOHO_CALLBACK_PATH, ZOHO_SCOPES, zohoBase } from "@/lib/zoho/config";
import { clientSummary, type ClientResult } from "@/lib/zoho/client";
import { zohoStatus, type ConnectResult } from "@/lib/zoho/oauth";

export const dynamic = "force-dynamic";

const RESULTS: Record<ConnectResult, string> = {
  connected: "Mailbox connected and verified. No email has been sent.",
  denied: "Authorization was cancelled in Zoho. Nothing was saved.",
  invalid_state: "This connection attempt is invalid or was already used. Start again from this page.",
  expired: "This connection attempt expired. Start again from this page.",
  forbidden: "Only an admin signed in to the CRM can finish the connection.",
  wrong_region: "Zoho returned a different data center than US. Nothing was saved.",
  exchange_failed: "Zoho did not issue the required tokens or permissions. Nothing was saved.",
  mailbox_mismatch: "The authorized Zoho account is not the configured sender mailbox. Nothing was saved.",
  unavailable: "The connection could not be completed. Nothing was saved.",
  no_client: "Save the Zoho Client ID and Client Secret first.",
  client_changed: "The Zoho client credentials changed during this attempt. Nothing was saved. Connect again.",
};
const CLIENT_RESULTS: Record<ClientResult, string> = {
  saved: "Client credentials saved. Connect Zoho Mail to authorize the mailbox.",
  unchanged: "Nothing changed. The saved secret was kept.",
  cleared: "Client credentials removed.",
  invalid: "Those values are not valid. Nothing was saved.",
  secret_required: "Enter the Client Secret. It is required when the Client ID is new or changed.",
  unavailable: "The credentials could not be saved.",
};
const GATES = [
  ["baseUrl", "ZOHO_OAUTH_BASE_URL"],
  ["encryptionKey", "ZOHO_TOKEN_ENCRYPTION_KEY"],
  ["sender", "ZOHO_MAIL_SENDER"],
] as const;
const pick = <T extends string>(map: Record<T, string>, value: string | undefined) =>
  value && Object.hasOwn(map, value) ? map[value as T] : null;

export default async function EmailConnectionPage({ searchParams }: { searchParams: Promise<{ zoho?: string; client?: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) return null;
  if (profile.role !== "admin") return <div className="p-8"><p className="text-sm text-muted">Only admins can manage the email connection.</p></div>;

  const params = await searchParams;
  const notice = pick(RESULTS, params.zoho) ?? pick(CLIENT_RESULTS, params.client);
  const { base, gate, origin } = zohoBase();
  const client = await clientSummary(base);
  const status = await zohoStatus();
  const connection = status.connection;
  const canConnect = !!base && status.installed && client.installed && (client.source === "crm" ? client.secretReadable : client.source === "env");

  return (
    <div className="p-4 sm:p-8 max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Email connection</h1>
        <p className="text-sm text-muted">Connect the Zoho Mail sender mailbox. Connecting does not send email or start sequences.</p>
      </div>
      {notice && <p role="status" className="rounded-lg border border-border bg-white p-3 text-sm">{notice}</p>}

      <section className="rounded-xl border border-border bg-white p-5 text-sm space-y-2">
        <h2 className="font-semibold">Status</h2>
        {!status.installed ? <p>Connection storage is not installed yet.</p>
          : !connection ? <p>Not connected.</p>
          : (
            <dl className="space-y-1">
              <div><dt className="inline text-muted">State: </dt><dd className="inline font-medium">
                {connection.state !== "connected" ? "Needs reauthorization" : !connection.clientCurrent ? "Needs reconnect: client credentials changed" : "Connected and verified"}
              </dd></div>
              <div><dt className="inline text-muted">Mailbox: </dt><dd className="inline font-medium">{connection.mailbox}</dd></div>
              <div><dt className="inline text-muted">Connected: </dt><dd className="inline">{new Date(connection.connectedAt).toLocaleString()}</dd></div>
              <div><dt className="inline text-muted">Permissions: </dt><dd className="inline">{connection.scopes.join(", ")}</dd></div>
            </dl>
          )}
        <p className="text-muted">Sequence emails stay pending setup. Sending is released separately after the connection is verified.</p>
      </section>

      {!base && (
        <section className="rounded-xl border border-border bg-white p-5 text-sm space-y-2">
          <h2 className="font-semibold">Server setup needed</h2>
          <p>The operator must finish server setup before credentials can be entered.</p>
          <ul className="space-y-1">{GATES.map(([k, label]) => <li key={k}>{gate[k] ? "Set" : "Missing"}: <code>{label}</code></li>)}</ul>
        </section>
      )}

      {origin && (
        <section className="rounded-xl border border-border bg-white p-5 text-sm space-y-2">
          <h2 className="font-semibold">1. Register in Zoho API Console</h2>
          <p className="text-muted">At api-console.zoho.com choose Server-based Applications and enter exactly:</p>
          <dl className="space-y-1 break-all">
            <div><dt className="text-muted">Client Name</dt><dd className="font-medium">247ROI CRM</dd></div>
            <div><dt className="text-muted">Homepage URL</dt><dd className="font-medium">{origin}/</dd></div>
            <div><dt className="text-muted">Authorized Redirect URI</dt><dd className="font-medium">{origin + ZOHO_CALLBACK_PATH}</dd></div>
          </dl>
          {base && <p>Sender mailbox: <span className="font-medium">{base.sender}</span></p>}
        </section>
      )}

      {base && client.installed && (
        <section className="rounded-xl border border-border bg-white p-5 text-sm space-y-3">
          <h2 className="font-semibold">2. Enter the Zoho client credentials</h2>
          <p className="text-muted">
            {client.source === "crm" ? (client.secretReadable ? "Saved in the CRM. The secret is stored encrypted and is never shown." : "A secret is saved but cannot be read with the current server key. Enter it again.")
              : client.source === "env" ? "Using operator-provided credentials. Saving here replaces them."
              : client.source === "cleared" ? "Credentials were removed." : "No credentials saved yet."}
          </p>
          <form method="post" action="/api/integrations/zoho/client" className="space-y-3" autoComplete="off">
            <input type="hidden" name="action" value="save" />
            <label className="block">
              <span className="text-muted">Client ID</span>
              <input name="client_id" required defaultValue={client.source === "crm" ? client.clientId ?? "" : ""} autoComplete="off" spellCheck={false}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2" />
            </label>
            <label className="block">
              <span className="text-muted">Client Secret</span>
              <input name="client_secret" type="password" autoComplete="off" spellCheck={false} data-1p-ignore="true" data-lpignore="true" data-bwignore="true"
                placeholder={client.source === "crm" && client.secretReadable ? "Saved. Leave blank to keep it." : ""}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2" />
            </label>
            <button type="submit" className="rounded-lg border border-border px-4 py-2 font-medium">Save credentials</button>
          </form>
          {client.source === "crm" && (
            <form method="post" action="/api/integrations/zoho/client">
              <input type="hidden" name="action" value="clear" />
              <button type="submit" className="text-sm text-muted underline">Remove saved credentials</button>
            </form>
          )}
        </section>
      )}

      {canConnect && (
        <section className="rounded-xl border border-border bg-white p-5 text-sm space-y-3">
          <h2 className="font-semibold">3. Authorize the mailbox</h2>
          <p className="text-muted">Sign in to Zoho as {base?.sender} and accept. Requested permissions: {ZOHO_SCOPES.join(", ")}.</p>
          <form method="post" action="/api/integrations/zoho/connect">
            <button type="submit" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white">
              {connection ? "Reconnect Zoho Mail" : "Connect Zoho Mail"}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
