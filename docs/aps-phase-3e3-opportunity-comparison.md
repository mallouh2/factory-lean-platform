# APS Phase 3E.3 · Production opportunity comparison

Phase 3E.3 compares up to 12 explicitly evidenced positive quantities and the fixed-work alternative with zero optional output. It uses [FL-MM-APS3-03](aps-phase-3-design.md#fl-mm-aps3-03--lot-sizing-and-optional-opportunities), the [3E.1 event-time evaluators](aps-phase-3e1-production-opportunity.md) and the [3E.2 continuity replay](aps-phase-3e2-opportunity-continuity.md). The original 3E.1 single result and 3E.2 lifecycle interfaces still work as before for existing callers. The new contract is internal and read-only.

## Decision rules

1. Bind one factory, product and exact stock unit, line, physical run, cutoff, current fixed-service revision, horizon, demand, material, Warehouse, finance and risk snapshot. Replay continuity, expire a terminated run and cap each candidate by the original increment, remaining window and unproduced quantity. Conditional, ambiguous, paused and stale evidence withholds a current ranking. Repeat the replay on changed evidence.
2. Require the same checked fixed baseline. Preserve known shortages and late or unverified service for customers and required replenishment. Every option retains the fixed work. The control at zero remains visible, with its own evidence status. The Phase 2 checker independently replays R12 fixed intervals, including rejection of a moved customer interval, a late material receipt, and a Maintenance conflict.
3. Evaluate the quantities in the immutable menu separately. Preserve exact demand, stock, time, protected material and production-increment limits. Reuse dated Warehouse, inventory capital, liquidity, operating reserve and budget checks when a candidate passes those limits. A known breach excludes a lot. Missing required evidence leaves it unsupported. An explicitly unconfigured optional limit is distinct from an unknown configured one.
4. Match setup, changeover and startup scrap savings to each completely replaced, distinct discretionary future operation. Verify its scope and revision and that candidate output can arrive by its supported future start. Sum each avoided operation once. A larger lot may replace the same 100 m entitled future operation, with the additional coverage reported separately. Count gross optional output, elapsed productive runtime and holding duration as effects. Realized savings remain unknown.
5. Retain additional inventory, time, dated cash and budget use, event-time capital increase and dated Warehouse peak/headroom. Retain acquisition, obsolescence, and holding, conversion and handling costs separately where supported. Missing values remain unknown. No payment is inferred from consumption of owned stock. No general operational response exposes the controlled financial details.

## Ranking and no-production control

**Maximum supported tested quantity** is the greatest explicitly tested physically and financially feasible size on a feasible baseline. It is available independently of which option, if any, is preferable. It does not imply economic justification or that any untested quantity is feasible or infeasible.

With a compatible approved controlled economics policy, compare exact expected incremental net benefit in one currency. The same future-operation population and financial model apply across the menu. Count supported avoided costs once. Subtract marginal holding costs over the model's declared period, conversion, handling and other evidenced incremental costs. Missing cost prevents a monetary preference. When all supported feasible candidates have complete comparable economics with no positive benefit, prefer zero optional production.

Without approved comparable economics, the controlled policy lists applicable benefit and exposure dimensions and may specify an explicit priority among them. An option dominates another when it is at least as good for every declared comparable dimension and strictly better for at least one. A known trade-off or numeric tie stays on the frontier unless an applicable approved priority separates it. Comparison never adds minutes, kilograms, currency or production quantities. Ordinary display follows stable quantity order. An operationally preferred alternative without a supported financial comparison remains an advisory scenario. No real decision priorities or cost coefficients are inferred from the fixtures.

## Independent controlled checks

| Example | Evidence and result |
| --- | --- |
| A | 100, 200 and 300 m fully replace the same independently supported 100 m future operation. Each avoids 45 minutes and 8 kg and keeps fixed service unchanged. Capital increases by 2,000, 4,000 and 6,000 respectively. Under the declared controlled dimensions, 100 m is preferred and 300 m is the maximum feasible tested quantity. |
| B | The 200 m lot avoids a second matched setup while 100 m ties up less capital. Both stay on the frontier. An explicit setup-first priority in the controlled case selects 200 m. |
| C | The 300 m lot exceeds budget. The 250 m lot passes. A 100 m lot still wins among the feasible alternatives in this comparison. |
| D–E | With 100 of savings and 150 of supported incremental costs, net benefit is −50 and zero wins. A missing holding rate leaves the monetary outcome unknown while other supported cost components remain visible. |
| F–G | Customer or required work, late fixed service and known baseline shortages prevent an unsupported preference. Stale or expired evidence removes eligibility. The controlled replay verifies the original remainder and excludes larger lots after attributed output. |

The in-memory comparator makes zero database reads per quantity. The guarded native diagnostic reuses one repeatable-read snapshot and returns no preferred or maximum quantity for APS1B-PIPE. It verifies scope and snapshot revisions. Continuity and optional output attribution remain unresolved and no demand forecast is operationally qualified. No UI, worker, persistent authorization or operational writer is added.

## Joint comparison and separate recovery scope

This result is scoped to one opportunity. A future joint contract needs a common factory, cutoff and horizon, immutable member opportunity and candidate identities, one approved fixed baseline and versioned shared raw-material, Warehouse, treasury and budget pools. It must attribute each dated demand, source lot, allocation, occupancy and payment once across selected options and replay their combined event streams under those shared limits. Independent feasibility gives no joint feasibility guarantee.

Phase 3E.4 can first compare one verified unfinished lot or approved rejected-output recovery route with replacement and no recovery. Require exact lot and quantity lineage, Quality disposition, verified finishing steps and yield, usable time, material custody, and independent capacity and financial evidence. Preserve all existing custody, release and posting semantics. Live activation, D7a–D7d, genuine financial and physical evidence, populated Purchasing, authorized workbook generation and owner review retain separate gates.
