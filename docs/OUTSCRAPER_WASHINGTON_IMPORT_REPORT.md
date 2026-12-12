# Washington tree-service Pacific pilot — imported and verified

## Outcome

Completed 2026-10-06. **125 new master leads and 125 memberships** imported into **Washington — Tree Services — Pacific Pilot**. Exact list ID: `cmux5vy4o00008zvpe92k717p`. Reused masters: 0. Read-only current queue predicate: **125 eligible**. All have format-valid published US phones; 110 have websites and 15 do not.

The prior approval blocker was resolved. The account was rechecked immediately before submission. No additional approval gate blocked execution.

## Discovery and cost

- One asynchronous basic Maps job: `ab-be699fc3-b4a4-467d-81be-da7ce3059a9a`. Journal persisted before submission; only this exact job was polled. No retries or supplemental jobs.
- Ten queries alternated tree service/tree removal across Seattle, Tacoma, Olympia, Vancouver, Spokane, Kennewick, Pasco, Yakima, Bellingham and Wenatchee. Per-query limit 25; totalLimit 250; dropDuplicates=true; no enrichment/add-on parameters. Both query-count × per-query limit and totalLimit were bounded below the authorized 300 additional units.
- **153 raw returned records; provider finished-job usage also 153 Google Maps Data units.** The 125-lead target was reached without another scrape.
- Published free tier: first 500 businesses per billing period. Preflight: 200 units, $0.00, no running requests. Final current-period quantity: **353 units**, Maps amount **$0.00**, invoice total/due **$0.00**, account balance unchanged at **$10.39**, **147 free units remaining**.
- Billing initially lagged at 200 units. A later independent balance read incorporated all 153 new units; final billing verified at `2026-10-06T21:00:32.254421+00:00`. Complete history: six jobs; no running jobs; has_more=false. No top-up, payment, subscription or billing-setting change.

## Filtering and reconciliation

153 inputs = 125 imported + 28 not imported:

| Reason | Records |
|---|---:|
| Outside Washington county polygons / listed state | 4 |
| Ambiguous within-source phone/domain/name identity (both sides held) | 6 |
| Supported national-chain identities (Bartlett/Davey) | 4 |
| Missing/invalid phone | 2 |
| Not primary tree/arborist service | 4 |
| Not operational | 2 |
| Qualified reserve held at 125 target | 6 |

Actual listed coordinates were checked against all 39 Washington county polygons from U.S. Census TIGERweb, plus the listed Washington state. The selected records have primary Tree service/Arborist service categories and OPERATIONAL status. Out-of-state records were not imported; an Oregon/Idaho base would fail the same state/polygon checks. Unknown independence is explicitly **unverified local candidate**, not independently owned as a verified fact.

Deduplication examined normalized main and existing structured-note alternate phones, normalized business names, website domains and Google place IDs against the entire CRM, including DNC records, plus the whole source batch. No existing row was rewritten. County round-robin selection spread the 125 imports; six otherwise-qualified reserves remain private and are not list members.

| Washington county | Imported |
|---|---:|
| Benton County | 4 |
| Chelan County | 4 |
| Clark County | 19 |
| Douglas County | 2 |
| Franklin County | 4 |
| King County | 19 |
| Pierce County | 12 |
| Spokane County | 20 |
| Thurston County | 18 |
| Whatcom County | 15 |
| Yakima County | 8 |

## Persistence and verification

- Reconfirmed the exact existing admin profile against Supabase Auth (same ID/email); no new Auth user or role change.
- Fresh private schema/row snapshot, fixed-ID plan and source hash before write. Genuine generated CUIDs and every mapped lead field validated through current shared organizer/lead schemas, including catalog and membership inputs.
- One bounded atomic insert-only transaction with brief table locks, exact baseline guards, owner guard, preservation checks and count guards. Journal changes to submitted/no-retry before network I/O.
- Separate read-only queries verified every imported field, exact list ownership/name, exact membership set, zero dial counters, active/no_contact status, and all pre-existing rows across the 12 snapshotted tables unchanged. Current queue predicate includes the persisted 24-hour unsuccessful-call cooldown.
- The journal blocks transaction replay. Read-only re-evaluation of the same selected 125 produces no additional masters. The six intentionally held reserve records remain eligible candidates, not a claim that no other candidates exist.

| Table | Before | After |
|---|---:|---:|
| call_intent_leases | 0 | 0 |
| call_intents | 13 | 13 |
| calls | 13 | 13 |
| lead_list_memberships | 195 | 320 |
| lead_lists | 4 | 5 |
| lead_tags | 0 | 0 |
| leads | 200 | 325 |
| org_settings | 1 | 1 |
| profiles | 1 | 1 |
| smart_views | 0 | 0 |
| tags | 0 | 0 |
| tasks | 0 | 0 |

## Stored context and limits

Existing source/external-ID fields and readable notes retain Maps URL/place ID, source query, retrieval timestamp, address/county/category, rating/review count, published hours/description when available, and **America/Los_Angeles** business timezone with coordinate/provider provenance. No schema change or automatic calling-hours gate was added.

Phone status is **format_valid_unverified**. Neither public listing, active status nor technical queue eligibility proves a working destination, consent, DNC clearance, independent ownership, verified decision-maker or lawful outreach. No calls, SMS, application-code/environment modifications or voice-provider configuration occurred. Authenticated browser queue/audio acceptance was not exercised.

## Evidence and files

Private evidence: `~/.config/crm/production-backups/outscraper-washington/` (raw results, preflight/final billing and history, polygon source, before/after/schema, owner proof, import/submission journals, transaction, shared-schema validation, exact readback, summary). Raw contact data and credentials remain outside Git; evidence files are mode 0600.

Private operators: `washington_discovery.py`, `washington_import.py`, `washington_billing.py`, `validate-washington-ids.cjs`, `test_washington.py`. Discovery parameter test and Washington state/category/closed/chain/phone/DNC/alternate-phone/ambiguous-duplicate filter test passed. Existing Lancaster operators were read/reused by adaptation, never rerun for prior-campaign writes.

Sources:
- https://outscraper.com/pricing/
- https://docs.outscraper.com/endpoints/google-maps-search/
- https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1
