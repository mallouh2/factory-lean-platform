# APS Phase 3D.4 · Integrated financial advisory

[Simplified financial planning](aps-phase-3d-financial-architecture.md) now includes one read-only advisory inside Purchasing request details and one inside the Planning proposal drawer. Basic Planning and Purchasing continue to use their existing permissions, operational checks and writers.

## Purchasing

The advisory reads the selected request through the existing Purchasing reader. The request binds factory, identity, revision, item, quantity, unit, supplier, and status. A dated estimate uses a supplier quote total in the active base currency. The inspected request contract has no authoritative payable amount or payment date. A requester can test a hypothetical amount and date in the advisory. Blank date explicitly means immediate on the factory-local date. The quote and assumptions are held only in the browser and calculation request.

- Confirm which portion of the payment is additional to the active aggregate obligations. Unknown inclusion withholds the comparison. Partial inclusion requires an explicit additional amount no greater than the quote total. An included amount creates no new cash movement in the estimate.
- When a remaining budget exists, independently confirm whether the quote total will reduce it or is already reflected. An unknown budget treatment can leave a usable cash estimate but withholds a combined fit conclusion. An unconfigured budget provides no budget authorization.
- The calculator reuses the same finance revision, currency and full supported horizon for baseline and candidate. A payment before opening or at or after the exclusive end is unavailable. Estimated immediate Purchasing availability is labeled as an immediate estimate even when the candidate uses a later date. A separately entered later date can show a conditional comparison for an entirely additional payment. The comparison preserves the quote and budget assumptions. Supplier terms and operational feasibility still require independent evidence.
- Reserve shortfall, negative-cash funding and budget shortfall are separate results. With 120,000 as the baseline minimum, 50,000 reserve and 60,000 remaining budget, a quote of 80,000 leaves 40,000 as the expected conservative minimum. The reserve shortfall is 10,000, the budget shortfall is 20,000 and the negative-cash funding gap is zero. The combined additional headroom requirement is 20,000.

## Planning, capital and Warehouse capacity

Planning binds the existing item, latest approved plan revision, line and hypothetical interval. Live evidence lacks a candidate-specific, dated reconciliation of owned and available materials, incremental acquisitions, ownership, manufactured output cost and settlement. The result marks the financial effect incomplete. Using verified already-owned materials can establish zero additional acquisition for those inputs only. Existing commitments and conversion costs do not imply a new payment. The cash requirement remains unknown without separate support.

Estimated owned inventory is read through the existing valuation adapter. A projected capital comparison requires independently reconciled inventory and dated movement evidence. It reuses the exact capital service where that evidence is supplied. The current native estimate remains partial and cannot produce a verified inventory limit result. The existing Warehouse advisory remains beside the Planning card and independently evaluates physical capacity. No quote or payment stands in for ownership or physical receipt, and there is no combined feasibility score.

## Access and consistency

The dedicated endpoint returns candidate outcomes and the minimum values needed to explain them. It requires the existing Purchasing or Orders view and the protected `finance:view` reader, which verifies factory membership. The general snapshot still excludes financial settings and advice. No new permissions or roles are introduced. The endpoint never returns opening bank cash, aggregate obligations, item costs or raw positions. Responses are private and use `no-store`.

Each evaluation reads current scope again and compares its basis with the submitted basis, which includes candidate identity and revision, the applicable finance revision, factory-local date, currency, horizon and stock evidence. Changed candidates or settings require a fresh check. Changing the scenario clears the previous result. A failed refresh clears it as well. Hypothetical comparisons call no operational command, writer or schema change.

## Next bounded slice

Phase 3E should compare one independently evidenced production opportunity against the approved baseline. Require a protected-order and material check, dated and attributable incoming inventory, verified Warehouse capacity, a supportable inventory-capital projection and incremental liquidity evidence. Use the existing exact comparison services and show the binding constraint and evidence gaps. Retain independent authorization for any optimization, application or mandatory enforcement.
