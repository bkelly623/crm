import { z } from "zod";
import { SDR_STATUSES } from "./constants";
import { organizerIdentifier } from "./organizer-validation";
export const listQuery = z.object({
  segment: z.enum(["active", "won", "trashed", "all"]).default("active"),
  q: z.string().max(300).optional(), myLeads: z.enum(["true", "false"]).optional(),
  listId: organizerIdentifier.optional(), tagId: organizerIdentifier.optional(),
  industry: z.string().max(120).refine(v => v === v.trim()).optional(),
  sdrStatus: z.enum(SDR_STATUSES.map(s => s.value) as [string, ...string[]]).optional(),
  sort: z.enum(["name_asc", "name_desc"]).default("name_asc"),
  after: z.string().min(1).max(500).refine(value => value === value.trim()).optional(),
}).strict();
/** Repeated scalar parameters are rejected, not silently last-wins. */
export function scalarQuery(params: URLSearchParams) {
  if (new Set(params.keys()).size !== Array.from(params.keys()).length) return null;
  return Object.fromEntries(params);
}
