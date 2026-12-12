import { expect, it } from "vitest";
import { mapRow } from "@/lib/leads/import-row";

it("writes import text to notes and never to call notes", () => {
  const row = mapRow({ business_name: "Arbor", notes: "Outscraper provenance", call_notes: "must not be copied", description: "unused when notes exists" });
  expect(row.notes).toBe("Outscraper provenance");
  expect(row).not.toHaveProperty("callNotes");
  expect(mapRow({ business_name: "Baker", description: "Source row" }).notes).toBe("Source row");
});
