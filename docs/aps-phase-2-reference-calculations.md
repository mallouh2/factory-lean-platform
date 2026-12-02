# APS Phase 2 · Independent reference calculations

**Controlled mathematical evidence · 1 December 2026.** Small synthetic cases verify the proposed [model](aps-phase-2-scheduling-design.md). Calculations ran in an independent JavaScript isolate with no app, solver, database access or operational records. The fixture uses integer minute ticks and exact integer quantities, with scrap stored in tenths of a kg for the schedule enumeration. The unit example uses rational arithmetic. These results are model checks. Plant validation and runtime benchmarking remain separate.

## 01. Assignment, occupancy and fair conventional comparison

Horizon [0,15), both lines open except the fixed L1 Maintenance reservation [9,10). Starting configurations are red on L1 and blue on L2. All setups occupy the line and must be contiguous with production. No existing mutable work, allocation conflicts, or qualifying constraints differ between baseline and candidate. Buffer is zero for this controlled comparison. This fixture's deadlines are already expressed in ready-production minutes with verified zero downstream lag.

| Order | Product/configuration | Quantity | Release | Priority | Due | L1 rate / duration | L2 rate / duration |
| --- | --- | ---: | ---: | --- | ---: | --- | --- |
| A | Red | 40 m | 0 | Urgent | 5 | 10 m/min / 4 min | 5 m/min / 8 min |
| B | Blue | 60 m | 0 | Standard | 10 | 20 m/min / 3 min | 6 m/min / 10 min |
| C | Red | 30 m | 3 | Standard | 12 | 10 m/min / 3 min | Ineligible |

| Line | Red to blue | Blue to red | Same verified configuration |
| --- | --- | --- | --- |
| L1 | 2 min, 0.4 kg | 2 min, 0.7 kg | Approved zero in both dimensions for this fixture |
| L2 | 3 min, 0.4 kg | 2 min, 0.6 kg | Approved zero in both dimensions for this fixture |

Dispatch by priority, deadline and stable order ID with earliest feasible completion. A takes L1 at 0–4. B chooses L1 because setup 4–6 and run 6–9 finish one minute earlier than L2 at 0–10. C cannot fit on L1 until after the fixed reservation. Its return setup is 10–12 and run 12–15. Selecting L2 for B instead permits A and C consecutively on L1. One best schedule is A at 0–4, C at 4–7, and B on L2 at 0–10.

| Result | Conventional | Exact fixture result |
| --- | ---: | ---: |
| Urgent late count and tardiness | 0, 0 min | 0, 0 min |
| Standard late count and tardiness | 1, 3 min | 0, 0 min |
| Completion of all scopes | 15 min | 10 min |
| Setup occupancy | 4 min | 0 min |
| Attributed setup scrap | 1.1 kg | 0 kg |
| Moved existing approved orders | 0 | 0 |

Independent checks enumerated the **12 assignment/sequence paths** and, separately, all **12,342** integer placement tuples before sequencing checks. Six path sequences admit a schedule, and 253 concrete tuples satisfy release, line, interval and setup constraints. Five concrete placements satisfy every deadline and share the optimal objective tuple **(0, 0, 0, 10, 0, 0)** for urgent tardiness, standard missed count, standard tardiness, makespan, setup minutes and tenths of kg. Equality of the urgent missed count follows from the single urgent order. The bounds are visible manually: B on L2 requires ten minutes, and B on L1 cannot leave C on time when A also meets its due date. A on L2 needs a two-minute initial setup plus eight minutes of production and is late. The result is optimal only for these fixture assumptions.

Reference enumeration procedure:

1. For each order enumerate each eligible line, each integer setup start in [release,15], and setup duration in {0,2,3}. Reject candidates ending after 15 or intersecting the line reservation. Candidate counts are 34, 33 and 11.
2. Take the Cartesian product. Sort each line's selected rows by setup start, confirm non-overlap, and check that the selected duration is exactly the directed setup for the witnessed predecessor on that line. Compute setup kg from the same directed pair. Accumulate exact time and mass.
3. For each surviving tuple compute missed counts, minutes late, makespan and setup costs. Take the lexicographic minimum and verify the conventional plan against the same checker. Tightening C's hard due date to minute 2 admits **zero** schedules because its release is minute 3. Keep the underlying capacity model and its tardiness diagnosis separate from the impossible hard promise.

**Units and boundary checks.** A 103 m run at 12 m/min needs 103/12 min = 515 s. A 60 s grid reserves 9 min with 25 s conservative slack. An exact pinned start at 00:00:30 is outside that grid and requires a compatible finer grid or a withheld proposal. A half-open interval finishing at minute 9 can touch [9,10); extending it by one second conflicts. If an arc has unknown scrap, compare only known common evidence and display missing coverage. Mandatory unknown occupancy with neither verified Basic coverage nor supported evidence prevents approving that placement.

## 02. Combined allocations, split limits and raw material prefixes

One pinned compatible recipe for a 100 m executable parent serves A's 60 m and B's 40 m. No stock remainder is netted twice. Both lines run 10 m/min. Eligible physical quantities use 10 m increments with minimum 30 m. An optional L2 economic minimum is 50 m. B requires complete shipment and has an additional approved 20-unit item in another product, ready at minute 11. Fixture deadlines are A minute 8 and B minute 12, with observed or approved fixture lead times as specified below.

A first run delivers 60 m at minute 6 from L1, and projected verified post-production handling takes one minute. A becomes ready at minute 7. L1 has an immutable hold [6,9). The 40 m run on L2 starts minute 6, completes minute 10, and is ready at minute 11 after the same handling. B's two items become ready together at max(11,11) = 11. A and B each have one minute of protected delivery headroom in this fixture. These dates establish modeled readiness only. Quality/receipt and dispatch remain authoritative. If the other item is missing, B's complete shipment stays open regardless of the 40 m run.

Availability at minute 0 is 14 kg gross eligible stock with 2 kg already committed to an external run. Additional physically received or separately conditional supply is 8 kg at minute 6. At 0.2 kg/m, the staged uses are 12 kg then 8 kg. Prefix balances after the two stages are **0 kg and 0 kg**. Both starts at minute 0 would need 20 kg against 12 kg. Their immediate deficit is **8 kg**. Losing the minute-6 supply yields **−8 kg** at the second stage, so that placement is unavailable in the firm scenario. Chronological comparison uses exact material units.

Assigning 40 m to L2 without a valid economic-minimum override is inadmissible when the 50 m policy is configured. Waiting for L1 after the hold moves B's extrusion to 9–13, so readiness is max(14,11) = 14 and B misses its modeled deadline by two minutes. A valid override permits the 40 m placement only if physical limits and all remaining guards pass. The modeled recommendation changes no order or inventory. A proposed 35 m split fails the 10 m increment even with override, and 20 m fails the physical minimum. Allocating 60 + 50 m from 100 m fails conservation by 10 m. A location/custody mismatch or new competing reservation requires revalidation. Unknown handling or delivery lead time cannot appear as approved zero.

## 03. Overlap, stability, buffer and uncertainty

- **Physical union.** Restart blocks [0,12) min and changeover blocks [5,14) on the same line. With separately verified resources and approved physical overlap, the line union is **14 min**, the arithmetic sum is 21 min, and the shared portion is 7 min. A validated 8 min Basic allowance for those same tasks and boundaries would be replaced by 14 min subject to authorization, an increment of 6 min. With unknown coverage or a resource conflict, no incremental capacity benefit can be claimed from the overlap. Count duplicate scrap attribution once at the physical posting. [Phase 1D occupancy reference](aps-phase-1d-reference-calculations.md#04-shared-resource-occupancy)
- **Protected work and stability.** Compare two otherwise feasible plans with equal service and replenishment. Plan P moves zero approved assignments and uses 14 min of covered setup. Plan Q moves one eligible assignment by 30 min and uses 9 min. The recommended primary ordering selects P. Show Q only as an alternative with a disclosed move for a 5 min predicted setup reduction. If the moved run is pinned within the 12-hour protected window, reject Q at feasibility, before ranking.
- **Buffer impact.** For readiness expressed in comparable delivery units, conventional A/B readiness on days 2/4 versus candidate days 3/3 and binding days 4/6 gives margins **2/2 → 1/3 days**. If A's policy protects two days, the candidate needs case-by-case approval after disclosing one day of buffer consumed. If A's forecast becomes day 5, this is one day late and cannot be approved as permissible buffer use. Never change promises based on the scenario.
- **Uncertainty.** For a separate synthetic two-candidate job due at tick 10, nominal completions of 8 and 9 both meet commitment. Stress completions of 11 and 10 give worst-case tardiness of **1 and 0 ticks** respectively. Recognize the second as a supported stress alternative only when the illustrative stress scenarios match verified uncertainty bounds for a pilot. No frequency, plant improvement or probability follows from two hand-specified rows.

Coverage for approval development must include a stale snapshot between review and apply, protected and unprotected order collisions, shared-supply contention, no comparable material unit, unknown repair time, source revision invalidation, and a search cutoff with and without a valid incumbent. Preserve infeasible/unknown distinctions. Neither these exact checks nor comparison to vendor capabilities implies production performance or plant validation.
