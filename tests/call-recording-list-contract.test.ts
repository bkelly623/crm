import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { parseRecordingList, recordingListQuery } from "@/lib/telnyx/recordings";

const leg = {
  legId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  controlId: "v3:RecordingChildControl0000001",
  connectionId: "2293384261075731400",
};
const id = "33333333-3333-4333-8333-333333333333";
const item = (extra: Record<string, unknown> = {}) => ({
  id, record_type: "recording", call_leg_id: leg.legId, call_session_id: leg.sessionId,
  call_control_id: leg.controlId, connection_id: leg.connectionId, source: "call", ...extra,
});
const page = (data: unknown[], meta: Record<string, unknown> = { page_number: 1, total_pages: 1 }) => ({ data, meta });

it("filters on every identity of the exact recipient leg, first page only", () => {
  const query = new URLSearchParams(recordingListQuery(leg));
  expect(Object.fromEntries(query)).toEqual({
    "filter[call_leg_id]": leg.legId,
    "filter[call_session_id]": leg.sessionId,
    "filter[call_control_id]": leg.controlId,
    "filter[connection_id]": leg.connectionId,
    "page[number]": "1",
    "page[size]": "50",
  });
  for (const bad of [{ legId: "x" }, { sessionId: "x" }, { controlId: "CA" + "1".repeat(32) }, { connectionId: "abc" }]) {
    expect(() => recordingListQuery({ ...leg, ...bad })).toThrow("invalid leg");
  }
});

it("accepts only a well-formed, exactly filtered single page", () => {
  expect(parseRecordingList(page([item()]), leg)).toEqual([{ id }]);
  expect(parseRecordingList(page([]), leg)).toEqual([]);
  expect(parseRecordingList(page([], { page_number: 1, total_pages: 0 }), leg)).toEqual([]);
  expect(parseRecordingList(page([item({ call_control_id: undefined, connection_id: undefined, source: undefined, record_type: undefined })]), leg)).toEqual([{ id }]);
});

it("throws on malformed listings instead of reading them as empty", () => {
  for (const body of [null, {}, { data: [] }, { data: {}, meta: { page_number: 1, total_pages: 1 } }, page([], {}), page([], { page_number: 2, total_pages: 2 }),
    page([], { page_number: 1, total_pages: "1" }), page([item()], { page_number: 1, total_pages: 0 })]) {
    expect(() => parseRecordingList(body, leg)).toThrow();
  }
  expect(() => parseRecordingList(page([item()], { page_number: 1, total_pages: 2 }), leg)).toThrow("list paged");
  expect(() => parseRecordingList(page(Array.from({ length: 51 }, () => item())), leg)).toThrow("list paged");
});

it("throws when a listed recording lacks identity or proves the filters were not applied", () => {
  for (const extra of [{ id: undefined }, { id: "not-a-uuid" }, { call_leg_id: undefined }, { call_session_id: undefined }]) {
    expect(() => parseRecordingList(page([item(extra)]), leg)).toThrow("list identity");
  }
  expect(() => parseRecordingList(page([null]), leg)).toThrow("list identity");
  for (const extra of [{ call_leg_id: "44444444-4444-4444-8444-444444444444" }, { call_session_id: "44444444-4444-4444-8444-444444444444" },
    { call_control_id: "v3:SomeOtherControlId00000001" }, { connection_id: "1293384261075731499" }, { source: "conference" }, { record_type: "other" }]) {
    expect(() => parseRecordingList(page([item(extra)]), leg)).toThrow("list filter");
  }
});
