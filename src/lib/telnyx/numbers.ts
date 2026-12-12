import "server-only";
import { TelnyxFlowError, isTelnyxPhoneId } from "./config";
import { telnyxFetch } from "./http";

const e164 = /^\+[1-9][0-9]{1,14}$/;

type ListedNumber = { id?: unknown; phone_number?: unknown; status?: unknown; connection_id?: unknown };

function asNumber(value: unknown, connection: string) {
  if (!value || typeof value !== "object") return null;
  const row = value as ListedNumber;
  if (typeof row.id !== "string" || !isTelnyxPhoneId(row.id)) return null;
  if (row.status !== "active" || row.connection_id !== connection) return null;
  if (typeof row.phone_number !== "string" || !e164.test(row.phone_number)) return null;
  return { id: row.id, phoneNumber: row.phone_number };
}

export async function ownedTelnyxNumbers(pageNumber = 0) {
  if (!Number.isInteger(pageNumber) || pageNumber < 0 || pageNumber > 99) throw new RangeError("Invalid inventory page");
  const connection = process.env.TELNYX_CONNECTION_ID;
  if (!connection || !/^[0-9]{8,32}$/.test(connection)) throw new TelnyxFlowError("misconfigured");
  const response = await telnyxFetch(`/phone_numbers?page[number]=${pageNumber + 1}&page[size]=50`);
  if (response.status === 401 || response.status === 403) throw new TelnyxFlowError("misconfigured");
  if (!response.ok) throw new TelnyxFlowError("unavailable");
  const body = await response.json() as { data?: unknown; meta?: { total_pages?: unknown; page_number?: unknown } };
  const rows = Array.isArray(body.data) ? body.data : [];
  const numbers = rows.map(row => asNumber(row, connection)).filter((row): row is { id: string; phoneNumber: string } => row !== null)
    .map(row => ({ sid: row.id, phoneNumber: row.phoneNumber, friendlyName: row.phoneNumber }));
  const totalPages = body.meta?.total_pages;
  const hasMore = typeof totalPages === "number" && pageNumber + 1 < totalPages;
  return { numbers, nextPage: hasMore && pageNumber < 99 ? pageNumber + 1 : null, hasMore, truncated: hasMore && pageNumber === 99 };
}

export async function ownedTelnyxNumberByPhone(phone: string) {
  const page = await ownedTelnyxNumbers(0);
  if (page.hasMore) throw new TelnyxFlowError("unavailable");
  const matches = page.numbers.filter(number => number.phoneNumber === phone);
  return matches.length === 1 ? matches[0] : null;
}

export async function ownedTelnyxNumber(id: string) {
  if (!isTelnyxPhoneId(id)) throw new TelnyxFlowError("invalid_caller");
  const connection = process.env.TELNYX_CONNECTION_ID;
  if (!connection) throw new TelnyxFlowError("misconfigured");
  const response = await telnyxFetch(`/phone_numbers/${encodeURIComponent(id)}`);
  if (!response.ok) throw new TelnyxFlowError("unavailable");
  const body = await response.json() as { data?: unknown };
  const number = asNumber(body.data ?? body, connection);
  if (!number || number.id !== id) throw new TelnyxFlowError("invalid_caller");
  return number;
}
