# Outscraper Lancaster-region tree-service campaign — supplemental result

## Current verified outcome (supersedes initial-job counts below)

**20 additional candidates imported; 80 total members and 80 technically queue-eligible leads** in the same list `cmuwpn5fl00001kvp41p725fz` (`Lancaster Region — Tree Services — Pilot`). Independent exact readback completed at 2026-10-06T13:34:04.873483+00:00.

**The 100–200 usable-lead goal remains unmet: 20 short of 100 and 70 short of the 150 target.** Discovery continued beyond the initial 60, using the entire authorized **200 provider-billed raw-record cap**. Raw records are not usable leads. No unrelated entries or known duplicates were added to inflate the count. Further paid Maps retrieval would exceed the campaign cap and was not performed.

- Final county totals: **44 Lancaster, 28 York, 8 Lebanon**; zero Chester/Delaware or other counties imported.
- **64 websites; 16 without websites.** All 80 phones are format-valid but unverified. Ownership and legal outreach eligibility remain unverified.
- Supplemental reconciliation: **94 records = 20 new masters + 74 skipped**. Original reconciliation: 106 = 60 imported + 46 excluded. Campaign: **200 = 80 imported + 120 excluded/repeated**.
- All 180 pre-supplement masters and every preexisting row in all 12 snapshotted tables were preserved exactly; final master count is 200. Existing list, memberships, notes, statuses, DNC, assignments, tasks, calls and settings were not altered.
- A new private baseline/owner proof, fixed-ID journal, checksum and transaction were persisted before the insert-only atomic append. Shared application schemas passed for all 20 new leads and existing list ID. Six synthetic filtering safety checks passed. Independent readback matched every new field, all 80 memberships and current queue cooldown predicates; read-only replanning yields zero further additions.
- No call/provider call requests, schema/environment/app-code changes, deployments, subscriptions, add-ons or payment changes occurred. Prior import writers were never replayed.

## Supplemental bounded discovery and complete query coverage

Before every supplemental submission, account validity/balance and complete running/finished request history were reconciled. The first free/billing check showed 106 basic Maps records at $0; remaining free quota was not explicitly exposed. Only basic Maps was requested, with `dropDuplicates=true`, `async=true`, English/US, and operational/phone filters; no enrichment parameters. Each new request's query count × per-query cap was no greater than the then-remaining authorized raw-record budget. Only exact submitted IDs were polled. Unused capacity was reclaimed only after finished history confirmed actual billed quantity; no completed query/request was reissued.

The following is an exhaustive ledger of the supplemental queries actually submitted, **not a claim of exhaustive market coverage**. All towns were targeted within Lancaster, York or Lebanon County. County polygons and actual categories filtered provider spillover.

### supplement: 58 actual records

Request `ab-3c6c16a6-c26b-4b2a-af34-93fae6006a88`; per-query limit 6; total cap 90.

- tree service, Hanover, York County, PA, USA
- tree removal, Dillsburg, York County, PA, USA
- tree service, Dover, York County, PA, USA
- tree service, Red Lion, York County, PA, USA
- tree removal, Shrewsbury, York County, PA, USA
- tree service, Stewartstown, York County, PA, USA
- tree service, Dallastown, York County, PA, USA
- tree removal, Wrightsville, York County, PA, USA
- tree service, Manheim, Lancaster County, PA, USA
- tree removal, Denver, Lancaster County, PA, USA
- tree service, Mount Joy, Lancaster County, PA, USA
- tree service, Peach Bottom, Lancaster County, PA, USA
- tree service, Palmyra, Lebanon County, PA, USA
- tree removal, Jonestown, Lebanon County, PA, USA
- tree service, Myerstown, Lebanon County, PA, USA

### supplement-final: 25 actual records

Request `ab-442a655d-880b-493f-841e-6b51827e9f61`; per-query limit 3; total cap 36.

- stump grinding, Conestoga, Lancaster County, PA, USA
- tree service, Strasburg, Lancaster County, PA, USA
- tree service, Paradise, Lancaster County, PA, USA
- stump grinding, Marietta, Lancaster County, PA, USA
- stump grinding, Millersville, Lancaster County, PA, USA
- tree service, Reinholds, Lancaster County, PA, USA
- tree service, East Earl, Lancaster County, PA, USA
- stump grinding, Landisville, Lancaster County, PA, USA
- tree service, Spring Grove, York County, PA, USA
- stump grinding, Glen Rock, York County, PA, USA
- stump grinding, New Freedom, York County, PA, USA
- tree service, Fredericksburg, Lebanon County, PA, USA

### supplement-last11: 9 actual records

Request `ab-3915b334-6e29-49c8-9392-bb302598453f`; per-query limit 1; total cap 11.

- tree service, Fawn Grove, York County, PA, USA
- tree service, Delta, York County, PA, USA
- tree service, Airville, York County, PA, USA
- tree service, Seven Valleys, York County, PA, USA
- tree service, Jacobus, York County, PA, USA
- tree service, Wellsville, York County, PA, USA
- tree service, Holtwood, Lancaster County, PA, USA
- tree service, Gap, Lancaster County, PA, USA
- tree service, Narvon, Lancaster County, PA, USA
- tree service, Schaefferstown, Lebanon County, PA, USA
- tree service, Richland, Lebanon County, PA, USA

### supplement-last2: 2 actual records

Request `a-4b087c37-758a-4550-9bdc-c9f5c1e4a188`; per-query limit 1; total cap 2.

- stump grinding, Cornwall, Lebanon County, PA, USA
- arborist, Bausman, Lancaster County, PA, USA

### Supplemental exclusion ledger

| Reason | Records |
|---|---:|
| existing_dnc_or_identity | 37 |
| ambiguous_within_source | 4 |
| prior_source_or_alternate_identity | 2 |
| outside_target_counties | 3 |
| not_tree_service | 2 |
| excluded_multilocation_chain | 2 |
| repeated_source_place_id | 24 |
| **Total** | **74** |

Repeated place IDs across supplemental jobs were locally collapsed before whole-source identity checks; all original source IDs/phones/names/domains were compared, including prior excluded listings. Existing alternate phones in structured notes were checked as well. Ambiguous different-place identities were held, and known Bartlett listings were excluded. A public listing is neither phone verification nor consent/DNC clearance.

## Cost readback and evidence

Finished request history reports **200 total Google Maps Data units** across five completed requests (106 + 58 + 25 + 9 + 2), no enrichment usage, no pagination remaining and no running jobs. Billing initially lagged, but the subsequent exact balance readback now also reports **200 Google Maps Data units, amount $0.00 and unit price $0.00**, **$0.00 upcoming invoice total and unchanged $10.39 balance**. Thus the current provider-reported campaign cost, including all 94 supplemental records, is **$0.00**. This is an actual current usage/upcoming-invoice readback, not a claim of a settled invoice. The previously verified published free tier is 500 records; the ordinary base-price bound would have been $0.60 for all 200 ($0.282 for the supplement), with no add-ons.

Private evidence is under `~/.config/crm/production-backups/outscraper-lancaster/`: each supplemental subdirectory retains its fresh request journal, complete raw response and account checks; `supplement-import/` contains merged source with exact job manifest, baseline, import journal, schema validation, SQL transaction, independent exact readback, summary and final account/history readbacks. All evidence files were checked mode 0600. Private new operator helpers: `lancaster_supplement_discovery.py`, `lancaster_final_discovery.py`, `lancaster_last11_discovery.py`, `lancaster_last2_discovery.py`, `lancaster_supplement_import.py`, `validate-lancaster-supplement.cjs`. These are journal-guarded one-shot operators, not app changes.

The approved raw-record cap is exhausted. No claim is made that these bounded searches found every business in the three counties or that 100+ clean leads are impossible there; only that **this authorized campaign yielded 80**. Reaching 100/150 requires a separately approved acquisition budget or another authorized discovery method, not silently exceeding 200 raw records.

---

# Historical initial-job report (60 leads; superseded by current totals above)

# Outscraper Lancaster-region tree-service pilot import

Verified 2026-10-06T13:25:29Z; billing readback performed afterward.

## Outcome

**Imported 60 new business candidates into `Lancaster Region — Tree Services — Pilot`.**

- Exact list ID: `cmuwpn5fl00001kvp41p725fz`.
- **60 memberships; 60 technically queue-eligible members**, independently counted with the current production queue predicates, including the 24-hour failed/busy/no-answer/canceled-call exclusion.
- Geography: **42 Lancaster County, 11 York County, 7 Lebanon County**. No Chester or Delaware County candidates imported.
- **50 have a published website; 10 do not.** All 60 have NANP-format-checked phones. Numbers are **format-valid, unverified**, not confirmed working business destinations.
- **106 source records reconciled: 60 imported + 46 excluded.** No existing master reused or overwritten.
- **The requested 150-business target and original 100–200 import range were not reached.** The actual bounded scrape yielded 106 listings, including irrelevant/out-of-area and ambiguous records. The import was not padded with unsuitable businesses.
- Known multi-location chain listings were excluded. Independence/ownership of the remaining local candidates is **not individually verified**; these are not represented as 60 proven independently owned companies.

## Actual scrape and cost

One authenticated asynchronous request was accepted by `https://api.outscraper.com/google-maps-search`; its exact request ID is `ab-fe20bcaf-bf94-4e43-be16-7757548c70b7`. The same request was polled and its successful, actual results downloaded. No second scrape, blind retry, enrichment, subscription, payment-method change or top-up was performed.

Official documentation confirms API-key header authentication, asynchronous retrieval, per-query `limit`, cross-query `totalLimit` and `dropDuplicates`. No enrichment parameter was supplied.[1][3]

The request used `totalLimit=150`, `dropDuplicates=true`, `limit=25`, `async=true`, English and US region, across these eight targeted queries:

- Tree service — Lancaster, Pennsylvania
- Tree removal — Ephrata, Pennsylvania
- Tree service — Elizabethtown, Pennsylvania
- Tree removal — Quarryville, Pennsylvania
- Tree service — New Holland, Pennsylvania
- Tree removal — Lititz, Pennsylvania
- Tree service — York, Pennsylvania
- Tree service — Lebanon, Pennsylvania

Lancaster-region queries were listed first, with York/Lebanon included for expansion in the same capped job. Provider execution was not assumed to be sequential. The eight per-query caps independently bounded candidate retrieval at 200, while the cross-query returned-record cap was 150. The official published base price was **$3 per 1,000 after the first 500 free businesses**, giving an authorized worst-case base estimate of **$0.60** at 200 candidates; no add-ons were requested.[2]

Read-only account preflight showed a valid account and no running or finished jobs in the available history (`has_more=false`). Free-tier remaining quantity was not exposed in the initial balance response; the scrape therefore proceeded within the authorized small paid bound rather than assuming it was free.

**Final account readback reports Google Maps Data usage of 106 places/businesses, amount $0.00, and unit price $0.00.** Upcoming invoice total was $0.00 and the account balance was unchanged. This is the provider's actual current usage/invoice readback, not a fabricated estimate or proof of a settled invoice. Request history independently reports exactly 106 Google Maps Data records and no enrichment usage.

## Filtering and deduplication

Google results were not assumed to honor the geography/trade query perfectly. Listed coordinates were checked against downloaded U.S. Census county polygons; candidates had to fall in Lancaster, York or Lebanon County. This is a check of listed map coordinates, not independent verification of a business's actual operating address or service territory.[4]

| Primary exclusion reason | Records |
|---|---:|
| Not a tree-service/arborist listing | 25 |
| Outside the three target counties | 9 |
| Ambiguous within-source identity/contact matches | 8 |
| Multi-location Bartlett listings | 3 |
| Missing or invalid phone | 1 |
| **Total excluded** | **46** |

Bartlett appeared at three locations under the same corporate domain; its official site describes a company with 3,000+ staff and local offices. It was excluded from this independent-business pilot rather than treated as three independent firms.[5]

Eight ambiguous listings were held in four groups: Michael Peiffer variants; Specialty Tree Service's Lancaster/York listings; Lewis Burns Tree Service/Burns Tree & Lawn; and Arborist Angels/Robinson's Family Tree Service. Both sides were excluded rather than choosing the first record or overwriting an identity. Specialty's official website explicitly identifies a family-owned business serving both Lancaster and York; that pair is a duplicate-business hold, **not** an assertion that it is a national chain.[6]

Deduplication compared normalized primary phones, business names and non-generic website domains across the whole source batch and all 120 existing production masters, regardless of status/list membership. Existing OSM alternate normalized phones were independently compared against all planned imports; zero collisions were found. Existing DNC records and previous-list entries were not bypassed, changed or copied. All 106 input records have private disposition records.

## Existing-field import and safeguards

New masters retain business name, published phone/website/address, tree-service industry, county market, source place ID in `external_id`, and `external_source=Google Maps via Outscraper`. Readable notes preserve the Maps source URL, retrieval date, place ID, published category, rating/review count, operational status, available published hours/description, query and an explicit unverified-contact/ownership/consent disclaimer. No raw JSON dump was placed in the CRM notes. Full original data is retained privately outside Git.

The existing source enum is `csv`; this is a storage compatibility value, not a claim that the application CSV uploader was used. New records are `active` / `no_contact`, zero prior dials, assigned to the exact existing admin as setter, with no closer. No profile was created or elevated.

Before writing:

1. Matched the existing admin profile to its exact Auth user ID and email; reconfirmed inside the transaction.
2. Took a private full-row snapshot of the 12 CRM tables and a read-only schema inventory. There were no active call leases.
3. Generated genuine CUIDs using the existing installed package. The exact list/lead IDs and all mapped editable fields passed the application's shared organizer/lead/list/membership schemas.
4. Persisted a mode-0600 fixed-ID import journal, source checksum and SQL transaction before submission.
5. Applied one timeout-bounded, insert-only transaction under brief table locks, with full baseline, owner, preservation and exact-delta guards. Submission was journaled before sending; no automatic write retry exists.

Independent readback verified every imported field, the exact owned list, all 60 memberships and the current technical queue count. **All preexisting rows across all 12 tables were unchanged**, including notes, DNC/status, assignments, prior lists, tasks, calls, settings, intents and leases. Production master count increased from 120 to 180; one list and 60 memberships were added. Read-only replanning found zero further additions. A private synthetic safety test passed for DNC/identity conflicts, both-sided source ambiguity, out-of-scope geography and invalid phones.

The existing Supabase management OAuth token required one normal refresh; rotated credentials were atomically saved with restrictive permissions and the exact CRM project reverified. No schema changes, environment changes, app-code changes, build, deployment, commit, call-provider requests, call intents or dialing were performed.

## Private evidence and limits

Evidence directory: `~/.config/crm/production-backups/outscraper-lancaster/` — API specification, query/job journal, submission response, complete raw results, account/history billing readbacks, county polygons/source, pre/post snapshots, schema/owner proof, import journal, validator receipt, transaction, exact readback and summary. Evidence files were verified mode 0600. These exports are evidence snapshots, not a tested full disaster-recovery backup.

Private operator scripts: `~/.config/crm/outscraper_lancaster.py`, `lancaster_import.py`, `test_lancaster_import.py`, `validate-lancaster-ids.cjs`. The prior import writer was not executed. No credential or private business-phone dump is included in this report.

Queue eligibility is a database-predicate result, not outreach consent, legal clearance, phone/contact verification, authenticated UI acceptance or proof of successful audio. Known chains were filtered but the remaining ownership still needs verification. The 46 excluded rows were not imported. No promise of 150 businesses is made.

## Sources

[1] https://docs.outscraper.com/endpoints/google-maps-search
[2] https://outscraper.com/pricing
[3] https://docs.outscraper.com/api-docs-data.json
[4] https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1
[5] https://www.bartlett.com
[6] https://specialtytreeservice.com
