# APS Phase 3D.3 · Simplified cash flow

The Financial Settings workspace shows a read-only liquidity estimate from one applicable saved revision. It uses the existing protected finance reader, with factory membership and `finance:view`. The settings editor continues to use the existing save path and permissions. Liquidity remains separate from estimated inventory capital, stored cash or bank records, and live Purchasing commitments.

## Timing and coverage

- The factory-local date comes from the protected settings reader. Opening cash supports an estimate only on its effective local date. A past opening is stale. Previously expected amounts do not establish actual settlements, and a partially elapsed period is not prorated. Review the existing settings, enter a current opening amount and reassess remaining cash movements.
- Use the saved weekly or month-end-clamped boundaries. The planning end is exclusive and can cut the final period short. That period uses the amount entered for its actual remaining interval. A missing row, blank amount, unsupported date, inconsistent revision or currency prevents supported affordability. Zero remains explicit. The period breakdown can still display amounts with evidence.
- Expected closing cash carries forward after adding estimated receipts and subtracting supplier and operating payments, one-time obligations and any supported incremental hypothetical payments. To estimate within-period cash conservatively, place undated obligations before collections. Keep dates on one-time obligations and independently supported dated candidate payments. With the same date and no finer ordering, payments precede receipts. Label shortage timing by period.
- A positive balance below reserve has a reserve shortfall. Negative cash has a separate funding gap. Use the lowest supported cash across the opening and horizon to calculate immediate cash headroom above the reserve. Limit it by the optional remaining Purchasing budget when configured. An absent budget leaves a cash-based estimate with the budget constraint unconfigured. All results are advisory and depend on the defined horizon and timing.

## Controlled comparison

The pure evaluator can compare the same revision against one hypothetical payment schedule. Each payment has a unique identity, supported date and confirmed inclusion state. Included amounts stay in the baseline only. An unknown inclusion or unsupported date withholds the comparison. Independently supported dates for portions of aggregate receipts are allowed in the pure comparison, within the saved aggregate and currency. The Cash Flow workspace uses the saved aggregate scenario. The [Phase 3D.4 advisory](aps-phase-3d4-financial-advisory.md) accepts a scoped hypothetical outgoing payment for calculation only. Inventory, Sales and manufacturing do not generate automatic cash events.

## Verification cases

| Case | Expected and verified result |
| --- | --- |
| CF01 | Baseline closes at 20,000. A 25,000 immediate payment closes at −5,000. The funding gap is 5,000 and reserve shortfall is 25,000. |
| CF02 | Early and late collection scenarios both close at 115,000. A late, undated or same-day collection still allows a 5,000 funding gap before the receipt. |
| CF03 | The reconciled 80,000 outstanding amount enters once as an aggregate obligation. |
| CF04 | Cash headroom of 15,000 binds before budget of 100,000. A 25,000 immediate payment produces a 10,000 reserve shortfall. |
| CF05 | An internal inventory transfer produces no cash entry. A candidate payment already included in expected obligations is counted once. |
| CF06 | Opening uses 60,000 unrestricted cash. Restricted cash does not enter the projection. |
| Four-week example | Closings 170,000, 160,000, 150,000 and 150,000. Minima 140,000, 120,000, 130,000 and 120,000. Cash headroom 70,000 and budget-limited affordability 60,000. |

Phase 3D.4 can start with a single read-only Purchasing candidate and its supported payment schedule. Bind the candidate to the same factory and effective settings revision. Require explicit incremental or included evidence for each payment, and return a short affordability or funding explanation under a separately approved disclosure policy. Preserve the existing operational writers and all activation gates.
