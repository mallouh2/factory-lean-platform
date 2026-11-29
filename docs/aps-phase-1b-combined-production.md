# APS Phase 1B combined production and allocation

**29 November 2026 · Owner accepted and complete.** The approved scope includes combined execution and allocation, both inventory accounting modes, shipment safeguards, eligible existing-stock reconciliation, unified order references, partial search, and the final Production History presentation. Phase 1C Changeover Standards is the next planning step. Scientific research and technical design precede a separate implementation approval.

25 November 2026. Phase 1B is installed in the canonical local preview on
`127.0.0.1:29719/factory_lean_quality_local`, data directory
`D:/FactoryLean/Preview/review-20261108/data`. The baseline is the
owner-approved Phase 1A checkpoint `03399112a4a3ee7c9f03ff1aeb9f55a65becb6f1`.
The applied forward migration `20261125110000_aps_combined_order_execution.sql`
has SHA-256 `6b6ccdf95bf4b6b4d1c879306e5399d4a90f31cb6196f47eab74c875f94c6b20`.
The local schema has no Supabase migration ledger. The installed Phase 1A
objects and prior Shift Handover objects were verified before applying it.
All 19 pre-existing operational table fingerprints matched after installation
and testing when the newly seeded demonstration records were excluded.

## Operational contract

- Planning may save a draft from compatible, currently unassigned work and
  review or discard the draft before confirmation. Discard releases its draft
  claims, retains the evidence in the fulfillment command history and rejects
  a delayed replay using that identity.
- Confirmation uses the original Phase 1A eligibility checks under the
  existing factory and structure locks. It verifies current demand, quantities,
  allocations, recipe contents, route and capability and recovers an identical
  retry for the confirming user. Existing free eligible stock must be reviewed
  first. An assigned source must be unscheduled explicitly in Planning. Active
  work and sources with material reservations or custody are excluded.
- Confirmation creates one ordinary, unscheduled Product Item with the
  reserved parent UUID and the earliest linked deadline. It transfers the
  covered incoming allocations, keeps the uncombined remainder on each source,
  and retires only fully covered unstarted sources. The original demand and
  deadlines remain linked. Creation and confirmation post no production, goods
  or material movements.
- Ordinary Planning, Floor, production recording, Warehouse and Quality paths
  retain authority. The order uses the existing line and product controls.
  The combined order guard rejects generic target changes and checks recipe and
  route evidence as the order is planned and enters execution. Planning shows
  original coverage and current allocation. Floor shows one order and no
  customer allocation controls. Sales and Warehouse keep their existing
  customer-scoped fulfillment and stock views.
- The owner confirmed both accounting timings. Legacy output is credited once
  at recording and the combined source is held out of eligible Sales stock
  until Warehouse acknowledgment. Acknowledgment allocates eligible stock
  without adding inventory. In the activated Manufactured Output path,
  recording and Quality release post no stock credit. Physical Warehouse
  receipt credits released finished goods once. Recoverable unfinished output
  uses the existing WIP path. Rejected output generates no eligible stock.
- The existing receipt logic allocates customer quantities by priority,
  requested deadline and order age, with undated demand last among equal
  priorities. Required replenishment uses the remaining stock before optional
  demand. Reservations and dispatch remain separate. The normal, pooled, and
  source-picked dispatch paths enforce the same complete-shipment policy
  described below.
- Planning can swap equal, unreceived incoming quantities between two compatible
  confirmed, scheduled, unstarted combined orders. The reason and actor are
  audited. The swap preserves the obligations on both orders and customer
  lines, and rejects a transfer that would jeopardize a delivery commitment.
  Existing Sales approval governs commitment changes. The APS swap cannot edit
  received lots, delivered quantities or historical postings.

## Allocation priority audit · 26 November 2026

**Confirmed defect in the installed receipt path.** The 5 m reservation is real. The 10 m was planned as replenishment and became eligible pooled stock after receipt. There is no separate reservation of those 10 m to replenishment. Eligible unreserved stock is 10 m from 21 m on hand and 11 m reserved. The preceding receipt was 6 m and all 6 m were reserved for Customer A. Both receipts have pooled reservation records. Neither has source-picked customer holds.

The approved draft captured a 5 m selection out of 30 m then eligible for `SO-0000287`, sourced from `PO-0001201`, and the full 10 m Warehouse request `PO-0001203`. Confirmation transferred the selected 5 m, left a 25 m standalone remainder, and retired the fully combined replenishment source. The draft records the chosen quantities, with no record of a separate reason for choosing only 5 m. Confirmation was consistent with the partial draft. It did not cause the receipt to overlook the eligible balance.

| Customer and deadline (factory local time) | Ordered / delivered / physically reserved | Unreserved | Future incoming coverage |
|---|---:|---:|---|
| A · `SO-0000286` · 27 Nov 09:03 | 30 / 0 / 6 m | 24 m | 4.5 m active on `PO-0001205`; 19.5 m unscheduled on `PO-0001199` |
| B · `SO-0000285` · 28 Nov 09:03 | 30 / 0 / 0 m | 30 m | 11 m active on `PO-0001205`; 19 m unscheduled on `PO-0001197` |
| C · `SO-0000287` · 29 Nov 09:03 | 30 / 0 / 5 m | 25 m | 25 m unscheduled on `PO-0001201`; the completed `PO-0001207` supplied its reserved 5 m |

All three requests are high priority, have the same exact product and meter stock identity, and have no recorded promised delivery date. The three standalone remainders have no line assignment, start, plan lock, material request, or shared-stock reservation. The 25 m of Customer C's future work covers its outstanding planning projection. It leaves Customer C short by 25 m of physical reservation. Customer A ranks first for extra eligible stock under the approved priority, deadline, and age rules, subject to protected commitments and permitted reconciliation. The audit did not assign the 10 m to anyone.

### Quantity model and root cause

For each confirmed and eligible Sales line, remaining delivery equals ordered less delivered. Physical shortfall equals remaining delivery less its live finished-stock reservations. Incoming work is tracked separately. A new reservation must fit both the physical shortfall and eligible unreserved stock. When replacing booked future supply, the same amount must be removed from the authorized incoming coverage and corresponding unproduced requirement atomically. Preserve already delivered quantities and protected commitments. Use actual Quality and receipt eligibility and the exact stock unit and product specification. Reservations increase reserved stock and leave on-hand quantities and physical postings unchanged. When allocating a finite eligible receipt, apply approved priority, date (undated last at the same priority), then order age ahead of required replenishment and optional stock. This is an ordered capacity assignment with source and policy constraints. It does not require an optimizer or a claim of factory-wide mathematical optimality.

`receive_manufactured_output` and `aps_allocate_legacy_receipt` first satisfy incoming allocations already linked to the specific production item, up to each linked amount. The shared `reserve_received_stock` fallback calculates need as `ordered − delivered − stock reservations − all incoming allocations` and clamps at zero. This gives each of the three customers zero calculated need despite a physical shortfall. It also sorts by order age alone, unlike the linked APS receipt path. Both effects were reproduced. Dated-before-undated and deadline-aware ordering inside the same APS receipt did pass the existing rollback fixture. A repair belongs in the authoritative receipt and reservation contracts, not in the History visualization.

### Expected versus observed

| Case and evidence | Expected | Installed result |
|---|---|---|
| 30 m demand, 15 m eligible, no other coverage. Pooled fallback rollback fixture. | 15 m reserved. | 15 m reserved. Same request replay did not double credit or reserve. |
| 30 m demand, 20 m physically reserved, 15 m new. Pooled fallback fixture. | +10 m reserved, 5 m free. | +10 m, 5 m free, 35 m on hand. |
| 30 m demand covered only by an unscheduled order, 15 m new. Pooled fallback fixture. | Physical stock has first claim if replacing the corresponding future work is authorized. | 0 m reserved, 15 m free; installed fallback suppressed the physical reservation. |
| Equal priority, different deadlines and age. Pooled fallback fixture and linked combined fixtures. | Earlier deadline wins even if the later deadline's order is older. | Pooled fallback assigned 15 m to the older, later-due order. Linked APS fixtures correctly sent the entire tested 8 m (legacy) and 6 m (Manufactured Output) to the earlier deadline. |
| Customer first, then required replenishment. Installed combined fixture and live `PO-0001207`. | Once eligible customer need is physically covered or protected from substitution, only eligible residual stock can cover replenishment. | The installed mixed fixture and owner example left 10 m free after linked demand. The owner's same-product balances show additional eligible customer demand, so this is not evidence that customer need was satisfied. |
| Required replenishment before optional stock. Arithmetic example with 15 m eligible, no uncovered customer demand, 10 m required replenishment, 8 m optional. | 10 m required, 5 m optional. | No implemented optional opportunity-stock receipt destination to run against. The example verifies the priority arithmetic only. |
| Concurrent reservation and retries. Two sessions, same eligible 10 m pool. | Second writer waits. No duplicate stock movement, dispatch, or reservation. | The second waited on the first. Each trial reserved the pool once, its retry kept on-hand unchanged, and rollback restored the original balances and movements. |
| Complete-shipment customer incrementally reserved. Pooled fallback and dispatch fixtures. | Reserve the eligible increment; reject incomplete physical dispatch. | 15 m reserved and partial dispatch rejected. The dedicated normal, pooled, and source-picked dispatch checks and the dispatch race passed. |

The [pooled rollback cases](../tests/aps-phase-1b-allocation-audit.local.sql), [reservation race](../tests/aps-phase-1b-allocation-concurrency.local.mjs), and both installed accounting-mode checks verify specific behavior against the quantity model. The live local demonstration verifies this incident and does not establish broad validation in a working factory.

### Installed correction · 26 November 2026

The owner authorized automatic substitution for eligible unscheduled, unstarted customer requirements and approved local application of the [forward-only migration](../supabase/migrations/20261126051629_aps_customer_allocation_priority.sql). The verified canonical PostgreSQL target was `127.0.0.1:29719/factory_lean_quality_local`, data directory `D:/FactoryLean/Preview/review-20261108/data`. The migration was tested with rollback before installation. Its SHA-256 is `22cae2f25599dfd57f2f2642cb96fa9a3d366462ae86ea7c35cd78ef50c6bf97`. The existing Phase 1B execution and dispatch migration files retained their hashes.

- Warehouse receipt, Quality reversal, and both production posting paths use the same priority, requested deadline, order age, and stable identifier tie-break. Preserve live reservations. Receiving still fulfills valid incoming allocations tied to that receipt first, ordered by the same ranking. The eligible remainder considers all approved Sales lines for the exact factory, product and unit. Its cap is the lesser of newly eligible residual stock and current eligible unreserved stock. It cannot sweep the historical free pool.
- For a Sales line, let `P = max(0, ordered − delivered − physically reserved)` and `I = outstanding incoming`. The allocator first uses genuinely uncovered demand `max(0, P − I)`. It then substitutes only eligible incoming quantities, with equal decreases to the forward allocation and its unproduced requirement. Physical reservation increases by exactly the amount assigned. Previously delivered quantities, on-hand inventory, and legacy and Manufactured Output posting rules stay independent. An unproduced requirement that reaches zero is retired by cancellation with its original references and recorded old/new target preserved.
- Substitution requires a standalone request with an exclusive incoming allocation matching its unproduced quantity. The customer has no recorded promised-delivery date. Any schedule history, planning lock, execution or output, replacement work, material request, reserved production stock, other customer's positive or received allocation, combined parent, or open combined draft protects the source. The allocation holds the existing shared structure/factory and row locks. Contention can require retry, and the protected receipt identity prevents a second posting. The audit links each replacement to the actor, receipt, customer, source requirement and before/after quantities. New cross-order receipt attributions are traceable to the production item. Historical attributions stay intact.
- A receipt can leave free stock when the only future work is scheduled or active. The existing equal-incoming swap does not convert that protected work to finished stock, and Phase 1B has no dedicated authorized substitution command for it. Keep those opportunities for Planning review. Optional opportunity stock has no receipt destination in Phase 1B. Required replenishment retains the eligible residual after customer allocation, with its planned purpose shown separately from pooled stock.

| Rechecked case | Expected and observed on the installed correction |
| --- | --- |
| 30 m, nothing physically reserved, 15 m eligible | Reserved 15 m. The same receipt request posted only once. Complete shipment could not dispatch the partial amount. |
| 30 m, existing physical reservation of 20 m, 15 m eligible | Added 10 m and left 5 m free. |
| 30 m future-only, eligible unscheduled requirement | The first 15 m receipt reserved 15 m and reduced the requirement to 15 m. A later 16 m receipt reserved the remaining 15 m, retired the requirement and left 1 m free. |
| 30 m protected by an approved schedule, 15 m eligible | Schedule, target and incoming allocation were identical after receipt. The 15 m stayed free. The receipt race also protected active `PO-0001205`. |
| Multiple eligible customers | High priority won over an earlier normal-priority deadline. Dated demand won over equal-priority undated demand. Earlier deadline won over order age among equally ranked dated orders. |
| Mixed linked customer and required replenishment | Both accounting fixtures reserved the linked 5 m and redirected the other 10 m to an eligible higher-ranked customer outside the mixed order. Legacy acknowledgment added no stock. Manufactured Output credited 15 m once, at physical receipt. |
| Concurrent receipts, reservations and dispatch | The second transaction waited. Each receipt and reservation was applied once during its transaction. Both rolled back. Full and partial shipment restrictions and source-picked dispatch passed separately. |

The quantity relationships were checked against hand-calculated outcomes and the installed transactional fixtures. Of 23 local table fingerprints, 22 matched before and after. The remaining table is the production-stock reservation projection. A subsequent worker cycle refreshed that projection's timestamps and evidence while its quantity and identity fingerprint stayed stable. The local browser demonstration verifies display and incident data. It does not validate outcomes on a live manufacturing operation.

**Existing 10 m proposal.** If reconciled through an authorized workflow, reserve the full 10 m for Customer A (`SO-0000286`), the earliest deadline at the same high priority. Customer A's physical reservation would rise from 6 m to 16 m and `PO-0001199` would fall from 19.5 m to 9.5 m. Leave the 4.5 m active allocation on `PO-0001205` intact. This would move available stock from 10 m to 0 m within the same 21 m on-hand balance. The migration performed no historical backfill. `PO-0001207` still shows the original 5 m attributed to Customer C, 10 m without customer attribution, and its separate planned replenishment and current pooled stock.

## Existing-stock reconciliation · 26 November 2026

The owner-authorized [forward-only migration](../supabase/migrations/20261126053438_aps_existing_stock_reconciliation.sql) is installed only on the verified canonical preview database. SHA-256 `4bc83dc565f267066fc9c73905fdce2ba1b7d15f470a3df64df8bc9956272956`. Warehouse **Allocate available stock** requires Warehouse edit, Orders edit and Sales view. The command rechecks expected eligible availability under the existing locks, reserves by approved priority, deadline and age, and reconciles only eligible unscheduled, unstarted customer requirements. A retry replays the original action. Stale availability, missing permissions and stock with no eligible customer need produce a clear error.

Production and Warehouse receipt, legacy acknowledgment and Quality reversal use the same allocator for newly eligible stock. A completed authorized Sales change or cancellation reallocates any reservation it actually frees, after the order change is final. A positive Warehouse adjustment likewise allocates newly eligible stock. The warehouse action is available for stock that is already free. It neither posts a receipt nor attaches a new reservation to a historical receipt. Existing approvals, source and Quality holds, shipments, material custody, approved schedules and active allocations retain their safeguards. The allocation event and any linked demand reduction are recorded in the fulfillment audit. Scheduled and active substitution remains for authorized Planning review.

### Verified live reconciliation and replenishment

| Quantity | Before | After |
| --- | ---: | ---: |
| Warehouse on hand | 21 m | 21 m |
| Warehouse reserved / unreserved | 11 / 10 m | 21 / 0 m |
| Customer A (`SO-0000286`) physically reserved / delivered | 6 / 0 m | 16 / 0 m |
| Customer A unscheduled `PO-0001199` / active allocation on `PO-0001205` | 19.5 / 4.5 m | 9.5 / 4.5 m |
| Gross incoming product output across active and unscheduled work | 75 m | 65 m |
| Customer delivery quantity still owed across all three Sales lines | 90 m | 90 m |
| Projected stock | 6 m | −4 m |

The authoritative on-hand pool includes the 11 m or 21 m reserved. Outstanding delivery already includes the reserved customer units. The decomposition before allocation is `10 m eligible free + 75 m gross incoming − 79 m incoming commitments − 0 m uncovered after physical and future coverage = 6 m`. After allocation it is `0 + 65 − 69 − 0 = −4 m`. The independent conservation check arrives at the same values with `on hand + gross incoming − outstanding delivery`: `21 + 75 − 90 = 6` and `21 + 65 − 90 = −4`. Both equations use the same exact product and meter unit, with no ineligible stock or confirmed incoming purchases in the snapshot. Within gross incoming, the active order contributes 11.5 m and the three unscheduled requirements contribute 63.5 m before and 53.5 m after. Sales still has 90 m to deliver. The decline of 10 m in projection comes from retiring future production capacity that the reserved stock replaced.

At −4 m projected, the 5 m minimum triggers review. The configured 10 m maximum gives `10 − (−4) = 14 m` suggested replenishment. The live Warehouse dialog displayed 14 m and retained explicit confirmation. No request was submitted. The original 10 m replenishment source `PO-0001203` remains retired within the historical `PO-0001207` plan. The completed receipt still attributes 5 m to Customer C and shows the other 10 m without historical customer attribution. Current pooled availability is 0 m.

This is the existing manual Min/Max suggestion. The future approved APS Phase 3 policy uses the maximum stock level as a ceiling and evaluates justified replenishment separately. This checkpoint preserves the manual calculation.

The live Warehouse command generated one allocation and demand-reconciliation audit plus a reservation ledger entry with zero physical stock delta. Seventeen evidence fingerprints covering physical movements, inventory transactions, official production, consumption, Quality, plan and receipt records, and immutable demand links matched the baseline. Rollback checks covered current stock, priorities, full retirement, protected work, stale requests, unauthorized actions, Sales reservation release, positive adjustment, competing requests, and both receipt modes. These checks verify the mathematical model and the local workflow. They do not establish operational validation at a working factory.

## Evidence

Run the [canonical rollback runner](../tests/aps-phase-1b.local.ps1) with
`-Installed` to verify the installed schema. It runs both accounting modes
inside separate rollback transactions.

| Controlled scenario | Observed result |
| --- | --- |
| Compatible customer requirements and mixed customer/replenishment | One parent per confirmation. Three customer requirements retained individual dates, including undated follow-up. Mixed output covered 5 m of customer demand and left 10 m available as replenishment. |
| Partial and complete legacy run | First 8 m went to the earlier eligible deadline at acknowledgment. Full run kept 21.5 m in stock and allocated, with zero dispatch. |
| Manufactured Output Quality correction | Acceptance reduced from 8 m to 6 m before receipt. Only 6 m credited and reserved on finished receipt. The 2 m recoverable group entered WIP. |
| Scrap and material accounting | Total scrap of 0.75 kg included 0.25 kg startup scrap. A single material consumption entry posted 4.75 kg for the legacy recording and 5.75 kg for the Manufactured Output recording with WIP. |
| Permissions, stale evidence and retries | Unauthorized confirmation, changed recipe contents and resubmission of a discarded draft were rejected. Confirmation, discard, incoming swaps, recording and Warehouse receipt retries preserved a single result. |
| Standalone workflow | An independent order scheduled, started, recorded 1 m, and acknowledged Warehouse receipt with one credit and no APS association in the rollback fixture. |

TypeScript and 63 focused Sales, Manufactured Output activation, and product
checks passed. Actual Planning and Factory Floor controls confirmed, scheduled,
and started both demo orders. Actual authenticated application endpoints
recorded production, applied Quality review and a pre-receipt correction,
posted finished and WIP receipts, and finished the mixed order. English desktop
and Arabic RTL desktop and 390 px mobile loaded actual Planning, Floor, Quality,
Warehouse, and Sales. Separate Quality and Warehouse review accounts loaded their
own data and were denied APS confirmation. The swap was verified through the
authenticated endpoint, including retry and reversal, while its full browser
form interaction was outside the visual check.

Two eligible requests held concurrent advisory waits on the same demand.
After lock release one created the draft, one returned a duplicate rejection,
and replay returned the winning draft. Only one set of demand links existed.

In rollback probes on the actual demonstrations, Quality reductions after
receipt created a reconciliation hold with `output_stock_unavailable` and
left the applied accounting in place. One probe retained the allocated 6 m.
A separate probe used the existing Sales approval and complete-order dispatch
commands to deliver 5 m inside its transaction. Reducing accepted output below
that quantity retained the delivered 5 m and put the correction on hold.
Both probes rolled back.

## Operational order identity and History

`production_orders.code` is the operational reference. `PO-0001207` is the completed executable order and `PO-0001206` identifies its parent demand request. The former History filter used the parent because the installed History reader groups recordings by request. A standalone executable order follows the same identity rule. Independently executable splits each have their own code, even when they share a request. Recordings, transfers, resumptions, downtime associations, and physical receipts keep their existing links to the executable order and retain their separate evidence. Combined orders retain their original customer or replenishment demand links.

The History selector resolves operational codes in the authorized factory. Its read adapter uses exact item IDs for results and exports and keeps native paging when the selection covers every item under its parent. When a split subset requires scanning the old parent-based result, or a legacy Quality search is very broad, the adapter rejects scopes larger than 10,000 candidate recordings and asks for a narrower search. Parent demand remains available separately in authorized traceability.

Order suggestions match literal case-insensitive substrings of the visible code before paging. For example, `07`, `207`, and `po-0001207` all find `PO-0001207`. Exact matches appear first, followed by prefixes and then other substring matches. Applying the filter still uses the exact selected order IDs.

Manufactured Warehouse receiving previously returned the parent request in its order field. Receiving, the Warehouse request search, and its export now resolve eligible receipt rows to the executable code under existing Orders view permissions. A Warehouse-only account retains its receipt workflow but cannot resolve that code through the installed reporting contracts. Its receipt remains searchable by product and the unavailable order reference is explicit.

Production progress uses the required production quantity as its denominator. Historical receipt attribution uses the order's Warehouse-received quantity as its denominator. Current product-level pooled availability is shown separately from customer reservations, delivered quantities, and planned replenishment.

## Owner review

Open the [local Planning preview](http://127.0.0.1:29721/?view=planning) and sign
in with the existing Review owner account. Filter Product to **APS 1B Demo ·
HDPE pipe**. The demos retain zero delivered quantities.

| Demo order | Recorded and allocated |
| --- | --- |
| `PO-0001205` · `3876b593-34a5-463d-a187-6c91695f1c6f` | Active on **APS 1B Demo · Extrusion**. Planned 21.5 m, split as 10.5 m for Customer A and 11 m for Customer B. Recorded 8 m finished and 2 m recoverable WIP. Quality rejected 2 m and released 6 m for receipt. All 6 m went to the earlier-due Customer A. Accepted demand remaining for this parent is 15.5 m. Total scrap was 0.75 kg, including 0.25 kg startup scrap, and raw consumption was 5.75 kg. |
| `PO-0001207` · `8380bed8-0e86-4917-8079-72473abca957` | Completed on **APS 1B Demo · Backup Line**. Recorded, accepted and received 15 m. Customer C reserved 5 m and required replenishment retained 10 m. Raw consumption was 7.5 kg. |

1. In Planning, select **APS 1B Demo · HDPE pipe** and open the active
   `PO-0001205` row or bar. The default view shows a compact order summary.
   Expand **Demand and deadlines** for the individual customer rows.
   For completed `PO-0001207`, open [Production History](http://127.0.0.1:29721/?view=productionHistory). Open the **Production
   Order** column filter, search for `PO-0001207`, select that code, and apply.
   Clear any date filter that excludes 25 November 2026. Select the `PO-0001207` recording and choose
   **Actions → View Details**. Open **Demand and deadlines**, then **Requirement
   and allocation** on the customer card. The production is complete. Customer C
   still has 30 m to deliver, including 5 m already reserved. The receipt chart
   separates 5 m attributed to Customer C from 10 m without customer attribution.
   The planned replenishment and current pooled availability appear separately.
2. In [Factory Floor](http://127.0.0.1:29721/?view=lines), find the two APS 1B
   demo lines. The extrusion line shows the active order. Use the Factory Floor
   execution history and Planning for the completed backup-line order.
3. In [Quality](http://127.0.0.1:29721/?view=quality), open the demo orders in
   **Quality determination**. Output `a0f47a9e-5929-45e4-beab-8d1825289bd5`
   belongs to the partial order, and `4bd2c1cd-953d-4ab4-8d97-08fbd0eef9da`
   belongs to the completed order.
4. In [Warehouse](http://127.0.0.1:29721/?view=warehouse), use **Inventory** and
   find **APS1B-PIPE**. It shows 21 m finished on hand, 11 m reserved and 10 m
   available. **Receipts** and the unfinished inventory show the two finished
   receipts and 2 m received as WIP.
5. In [Sales](http://127.0.0.1:29721/?view=sales), search **APS 1B Demo**.
   Customer A `SO-0000286` has 6 m reserved and 24 m outstanding beyond that
   reservation. Customer B `SO-0000285` has 0 m reserved with 30 m outstanding.
   Customer C `SO-0000287` has 5 m reserved and 25 m outstanding beyond it.
   Every order has 0 m delivered. The 30 m ordered quantities are unchanged.

## Dispatch integrity correction

The pooled quantity command checked stock for the selected line without
checking whether that line could ship separately. The normal command also
accepted a selected line on a complete-shipment order once all lines were
reserved. Forward migration
`20261125130000_sales_dispatch_delivery_integrity.sql` applies the shared
scope check to both RPCs. Source-picked dispatch delegates to the normal
command. Each write holds the existing factory and fulfillment locks and
retains the actor-bound request replay.

Complete shipments must cover every remaining line together. A single
remaining line can use the pooled route for its entire quantity. A line
explicitly approved for release as ready can ship eligible partial quantities.
Existing reservation, source, Quality hold, and posting checks still
determine what is physically eligible. Warehouse offers a whole-order
confirmation when the complete order is eligible for pooled dispatch.

The owner-authorized migration was installed only in the canonical local
database. Its SHA-256 is
`c5c0644dd606690669dc73a0b224f0433ac64ebb77e6fb678f5db4544d7493663`.
All 187 earlier migration hashes and all 16 captured operational table
fingerprints matched. No shipment persisted from verification.

- The local SQL fixture verifies incomplete and fully ready multi-product
  orders, single-line complete shipment, opt-in partial shipment, source-picked
  dispatch, excess quantities, exact retries, and unchanged rows after rejection
  under normal, pooled, and source-picked commands.
- The two-session check observed the normal command waiting behind the
  pooled command on the same order. Each transaction deducted once, retried
  to the same result, and rejected a fresh submission after the quantity was
  exhausted. Both transactions rolled back.
- Both legacy and Manufactured Output fixtures passed against the installed
  schema. TypeScript and 64 focused checks passed. The two APS demo orders
  and their original stock, Quality, and allocation evidence remain available.
- The live Warehouse dialog blocked incomplete `SO-0000286` on English
  desktop and Arabic RTL mobile. The English desktop dialog offered the
  complete-order action for fully eligible `SO-0000025`. No browser shipment
  was submitted.

### Final presentation review

Planning keeps combined-order customer details in the detail panel. The row and
tooltip show a customer count without listing each customer. Production History
uses the existing protected draft, production-order, receipt, Sales and stock
readers. The replenishment figure describes the quantity left from receipt
after customer allocations, and pooled availability is shown separately because
current pooled inventory cannot be attributed to a single production order.
TypeScript and 55 focused checks passed. The live Planning row, tooltip and
demand detail were checked on English desktop. The live completed-order
History detail was checked on English desktop, Arabic RTL desktop and 390 px
mobile. The canonical data still contains the previously seeded review orders.

### Owner acceptance and inventory clarification · 29 November 2026

The owner accepted the functionality, search, visible order references, design, progress indicators and allocation calculations. The final presentation labels the 15 m original receipt as 5 m customer-attributed and 10 m added to shared stock at receipt. A separate collapsed-by-default current stock disclosure uses the existing authorized Warehouse reader for the product and unit. It shows 21 m physical, 21 m reserved and 0 m available, with permitted customer reservation details. Customer C has 5 m reserved, 25 m unreserved, and no delivery. The existing-stock audit recorded a separate 10 m reservation for Customer A, bringing its reservation to 16 m and reducing eligible unscheduled demand from 19.5 m to 9.5 m. The audit links to an availability event. It supplies no PO-0001207 receipt or source attribution.

Existing accounting and operational permissions, order and receipt evidence, and the priority, deadline and age policy are preserved. Scheduled and active requirements remain protected. Cross-order pooled stock adds no receipt or delivery. Wholesale historical discovery outside Production History and permission-limited Warehouse order lookup remain documented limitations. Current pooled stock carries no per-production-order attribution. No replenishment was submitted.

Final verification passed TypeScript and 132 focused tests. The canonical browser verified the original receipt, on-demand current stock, both customer reservations, operational order references, `07` and `207` search, and English desktop and Arabic RTL desktop and mobile layouts. Read-only snapshots before and after matched for balances, reservations, movements, delivered quantities, incoming allocations, manufactured receipt events and fulfillment audit records.
