import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { answerIncoming, hangupLeg } from "@/lib/telnyx/commands";
import { TelnyxFlowError } from "@/lib/telnyx/config";

const controlId = "v3:ParentControlIdValue0001";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("TELNYX_API_KEY", "synthetic-server-key");
});

function rejected(status: number, code?: string) {
  return Response.json(code ? { errors: [{ code }] } : { errors: [{ title: "no code" }] }, { status });
}

it("treats only a hangup 422 code 90018 as an already-ended call", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => rejected(422, "90018")));
  await expect(hangupLeg(controlId, "22222222-2222-4222-8222-222222222222")).resolves.toBeUndefined();
});

it("still fails a hangup 422 with a different provider code", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => rejected(422, "10015")));
  await expect(hangupLeg(controlId, "22222222-2222-4222-8222-222222222222")).rejects.toMatchObject({ code: "rejected", providerCode: "10015", providerStatus: 422 });
});

it("still fails a hangup when the provider returns 500", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => rejected(500, "90018")));
  await expect(hangupLeg(controlId, "22222222-2222-4222-8222-222222222222")).rejects.toBeInstanceOf(TelnyxFlowError);
  await expect(hangupLeg(controlId, "22222222-2222-4222-8222-222222222222")).rejects.toMatchObject({ code: "uncertain", providerStatus: 500 });
});

it("does not treat code 90018 as success for answer", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => rejected(422, "90018")));
  await expect(answerIncoming(controlId, "22222222-2222-4222-8222-222222222222")).rejects.toMatchObject({ code: "rejected", providerCode: "90018" });
});
