export function mapRow(row: Record<string, string>) {
  const get = (...keys: string[]) => {
    for (const k of keys) {
      if (row[k]) return row[k];
    }
    return undefined;
  };

  return {
    businessName: get("business_name", "company", "business", "name") ?? "Unknown",
    contactName: get("contact_name", "contact", "first_name"),
    phone: get("phone", "phone_number", "mobile"),
    email: get("email", "contact_email"),
    website: get("website", "url"),
    revenue: get("revenue", "annual_revenue"),
    location: get("location", "state", "city"),
    industry: get("industry", "sic"),
    market: get("market"),
    type: get("type"),
    source: "csv" as const,
    notes: get("notes", "description"),
  };
}
