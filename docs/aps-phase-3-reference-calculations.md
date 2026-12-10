# APS Phase 3 independent reference calculations

The [Phase 3D.1 controlled acceptance](aps-phase-3d1-capital.md#controlled-acceptance) checks R08–R11 with the exact valuation evaluator. [CF01–CF06](aps-phase-3d-financial-architecture.md#independent-future-liquidity-cases) are independently calculated specifications for later liquidity and budget work.

3 December 2026 · Synthetic design verification. The fixtures use exact integer quantities, exact integer cents and a simple enumeration in isolation from the application. They establish expected results for the proposed rules. They provide no estimates of actual demand, plant readiness, solver throughput, financial benefit or live data coverage.

| Case | Inputs and independently expected result |
|---|---|
| R01 · Confirmed overlap | Forecast P is 100 and 60 in periods 1 and 2. Represented confirmed P is 70 and 80, and an uncovered special order adds 15 in period 1. Residual forecast is 30 and 0. Gross planning demand is 115 and 80. The 20 above the second forecast does not cancel the first period's residual. |
| R02 · In-progress bucket and reservation | Of 70 represented confirmed units, 20 shipped and 50 remain. The whole-bucket residual is 30 and remaining planning demand is 80. A reservation covers 10 of the still-open 50. Production coverage begins at 40 before considering free stock. Reservation and shipment remain separate. |
| R03 · Intermittent and seasonal forecasts | At one origin the observed series is `[0, 0, 6, 0, 0, 0, 9, 0]`. With initialization at 6 and gap 3, smoothing 0.5 gives size 7.5, gap 3.5 and a Croston rate of 15/7, rounded for display only. A seasonal fixture with period 4 and training `[10,20,10,30,12,23,11,34]` forecasts `[12,23,11,34]`. Later actuals `[13,22,12,33]` yield MAE 1 and zero mean signed error. The last-value baseline has MAE 14. All coefficients and values are fixture assumptions. |
| R04 · Zero and missing forecast evidence | MAE for actual `[0,0]` and forecast `[0,2]` is 1. Percentage error is undefined. Constant training also gives a zero MASE denominator. With all history unobserved and no approved comparable, return insufficient evidence and create no optional recommendation. |
| R05 · Stock-first and priority | Open confirmed need 90 includes 20 protected reservations already assigned to it. Free eligible stock is 55, so uncovered customer production is 15. Required replenishment is 12. When verified capacity only permits 25, the reference serves 15 customer units and 10 required, leaving 2 required unmet and 0 optional. |
| R06 · Stock maximum and expiry | Given stock headroom 18, authorized demand before the holding deadline 11, verified free run capacity 16 and increment 4, recommend at most 8. If 4 have been physically produced when continuity ends, expire the remaining 4 and keep the produced 4 and their ordinary accounting. |
| R07 · Time-phased warehouse capacity | Opening 85 of 100 pallet positions, receipt +25 at 10:00, departure −20 at 11:00. Closing 90 fits, peak 110 fails by 10. Moving the departure before receipt gives peak 90 if dispatch evidence supports it. Same timestamp with unknown independent ordering uses the 110 upper bound, not 90. |
| R08 · Physical versus ownership events | Ownership of 30 lots at 20.00 each adds 600.00 capital on day 1 and uses zero warehouse positions. Receipt on day 3 moves the same value into material and occupies 30 positions under the fixture conversion. The receipt adds zero new capital. |
| R09 · Conversion and financial departure | 600.00 initial material. Issue 240.00 of its value to WIP, accrue 60.00 eligible conversion cost, and move the resulting 300.00 into finished goods. Total inventory cost is 660.00. The confirmed ownership exit removes 300.00 once. An FX example values 250.00 foreign currency units at a fixture rate of 0.70 base per foreign unit as 175.00 base. |
| R10 · Dated capital ceiling and recovery | Day 0 value 80,000 under 100,000. New 70,000 ceiling effective day 1 creates 10,000 opening overage. The approved recovery baseline reaches 70,000 by day 3. A candidate that increases overage to 12,000 on day 2 is rejected by the proposed non-worsening safeguard, even if it reaches compliance by day 3. |
| R11 · Missing mandatory inputs | Opening known capital 60,000 under a 70,000 cap plus one unknown cost does not establish compliance. Above a limit on the known nonnegative subtotal is a known breach even with an incomplete total. Unknown occupied capacity conversions prevent compliant certification for the affected scope. Unknown demand produces no speculative optional lot. |
| R12 · Same-input schedule and independent checking | One line with slots 0–6, unit-time production, customer 2 due by 3, required 2 due by 5, optional 2 eligible in the continuous same-product run that follows required work. Conventional fixed-demand dispatch completes at 2 and 4. Exhaustive enumeration admits optional 2 at 4–6 with the same customer and required outcomes and no optional displacement. A late verified material arrival at 5 invalidates the optional lot, as does an occupancy limit that would bind after receipt. The original fixed-work schedule survives both constraints. |
| R13 · Cycle service and fill rate | Lead-time demands `[8,10,14,18]`, target 14. Three of four cycles avoid a stockout, and 46 of 50 units are filled under the fixture lost-sales convention. The distinct results are 75% cycle service and 92% unit fill. Average inventory holding and proposed service policies require their own evidence. |
| R14 · Lot-size trade-off | Demand 3 per period for two periods, one setup cost 10, holding cost 1 per unit per period. Two lots cost 20. One early lot costs 13, if capacity allows six and inventory constraints allow holding three. Capacity four makes a six-unit early lot infeasible. |

## Reproduction

Run the fenced JavaScript in a Node.js process with no application imports. The candidate schedule search is enumeration with fixed known durations, not the Phase 2 solver. The outside checker independently verifies candidate scope, durations, overlap, anchor adjacency and the scenario gates.

```js
import assert from 'node:assert/strict';

const total = values => values.reduce((sum, value) => sum + value, 0);
const difference = (actual, forecast) => actual.map((value, index) => forecast[index] - value);
const mae = errors => total(errors.map(Math.abs)) / errors.length;

const forecast = [100, 60];
const confirmed = [70, 80];
const special = [15, 0];
const residual = forecast.map((value, index) => Math.max(0, value - confirmed[index]));
assert.deepEqual(residual, [30, 0]);
assert.deepEqual(residual.map((value, index) => value + confirmed[index] + special[index]), [115, 80]);
assert.equal(70 - 20 + residual[0], 80);
assert.equal(70 - 20 - 10, 40);

const intermittent = [0, 0, 6, 0, 0, 0, 9, 0];
const [first, second] = intermittent.map((qty, i) => qty > 0 ? i : -1).filter(i => i >= 0);
const doubledSize = intermittent[first] + intermittent[second];
const doubledGap = first + 1 + second - first;
assert.deepEqual([doubledSize, doubledGap], [15, 7]);
const seasonal = [10, 20, 10, 30, 12, 23, 11, 34].slice(-4);
const actual = [13, 22, 12, 33];
assert.equal(mae(difference(actual, seasonal)), 1);
assert.equal(total(difference(actual, seasonal)), 0);
assert.equal(mae(difference(actual, [34, 34, 34, 34])), 14);
assert.equal(mae(difference([0, 0], [0, 2])), 1);
const constantTraining = [5, 5, 5];
const naiveScale = mae(difference(constantTraining.slice(1), constantTraining.slice(0, -1)));
assert.equal(naiveScale, 0);
assert.equal(total([0, 0]), 0);
const hasDemandEvidence = false;
assert.deepEqual(hasDemandEvidence ? [8] : [], []);

const customerNeed = Math.max(0, 90 - 20 - 55);
const requiredServed = Math.min(12, 25 - customerNeed);
assert.deepEqual([customerNeed, requiredServed, 12 - requiredServed], [15, 10, 2]);
const optionalLot = Math.floor(Math.min(18, 11, 16) / 4) * 4;
assert.deepEqual([optionalLot, optionalLot - 4], [8, 4]);

const levels = (opening, orderedDeltas) =>
  orderedDeltas.reduce((history, delta) => [...history, history.at(-1) + delta], [opening]);
assert.deepEqual(levels(85, [25, -20]), [85, 110, 90]);
assert.deepEqual(levels(85, [-20, 25]), [85, 65, 90]);

const ownedTransit = 30n * 2000n;
assert.equal(ownedTransit, 60000n);
const capitalByDay = [0n, ownedTransit, 60000n];
const warehousePositionsByDay = [0, 0, 30 * 1];
assert.deepEqual(capitalByDay, [0n, 60000n, 60000n]);
assert.deepEqual(warehousePositionsByDay, [0, 0, 30]);
const consumed = 24000n;
const converted = consumed + 6000n;
const finished = converted;
assert.equal(ownedTransit - consumed + (converted - finished) + finished, 66000n);
assert.equal(66000n - finished, 36000n);
assert.equal(25000n * 70n / 100n, 17500n);
const overage = (value, cap) => Math.max(0, value - cap);
assert.equal(overage(80000, 100000), 0);
assert.deepEqual([80000, 77000, 70000].map(value => overage(value, 70000)), [10000, 7000, 0]);
assert(overage(82000, 70000) > overage(77000, 70000));
const upperLimitStatus = (known, unknown, cap) =>
  known > cap ? 'known breach' : unknown ? 'uncertified' : 'within limit';
assert.equal(upperLimitStatus(60000, true, 70000), 'uncertified');
assert.equal(upperLimitStatus(71000, true, 70000), 'known breach');

const isFeasible = (starts, {optionalMaterialAt, openingOccupancy, warehouseCap}) => {
  const [customer, required, optional] = starts;
  const jobs = [customer, required, optional].filter(start => start !== null).sort((a, b) => a - b);
  const allFit = jobs.every((start, i) =>
    start >= 0 && start + 2 <= 6 && (i === 0 || jobs[i - 1] + 2 <= start));
  const optionalFits = optional === null ||
    (optional === required + 2 && optional >= optionalMaterialAt && openingOccupancy + 2 <= warehouseCap);
  return allFit && customer + 2 <= 3 && required + 2 <= 5 && optionalFits;
};

const conventional = [0, 2, null];
const slots = [0, 1, 2, 3, 4];
const candidates = [];
for (const customer of slots) {
  for (const required of slots) {
    for (const optional of slots) {
      candidates.push([customer, required, optional]);
    }
  }
}
const available = {optionalMaterialAt: 0, openingOccupancy: 8, warehouseCap: 10};
const late = {...available, optionalMaterialAt: 5};
const full = {...available, openingOccupancy: 9};
assert.deepEqual(candidates.filter(starts => isFeasible(starts, available)), [[0, 2, 4]]);
assert.equal(candidates.filter(starts => isFeasible(starts, late)).length, 0);
assert.equal(candidates.filter(starts => isFeasible(starts, full)).length, 0);
assert([available, late, full].every(scenario => isFeasible(conventional, scenario)));

const demand = [8, 10, 14, 18];
assert.equal(demand.filter(value => value <= 14).length / demand.length, 0.75);
assert.equal(total(demand.map(value => Math.min(value, 14))) / total(demand), 0.92);
const cheapestTwoPeriodPlan = periodCapacity => {
  const feasibleCosts = [];
  for (let early = 3; early <= Math.min(6, periodCapacity); early++) {
    const late = 6 - early;
    if (late <= periodCapacity) {
      const setups = 1 + Number(late > 0);
      feasibleCosts.push(10 * setups + early - 3);
    }
  }
  return Math.min(...feasibleCosts);
};
assert.equal(cheapestTwoPeriodPlan(6), 13);
assert.equal(cheapestTwoPeriodPlan(4), 20);
console.log('Phase 3 synthetic reference checks passed (R01–R14).');
```

R04 and R11 include specification outcomes for unavailable evidence. The numerical harness checks their arithmetic and states where applicable. R06 uses a manufactured quantity already posted before expiry as a fixture input. The counter, approvals, warehouse postings, protected schedules and worker were outside the experiments.

## Phase 3B forecasting reference cases

The independent calculation file imports only Node assertions. Run `node docs/aps-phase-3b-reference-checks.mjs` in the repository. All 14 cases passed on 3 December 2026. They verify design arithmetic and evidence boundaries on fixed synthetic inputs only. They establish no factory forecast, preferred production method, approval threshold or readiness.

| Case | Independent result and acceptance |
| --- | --- |
| B01 · Stable | Flat observations of 10 give naïve, two-period average and SES of 10. Holdout MAE is 0 and MASE is unavailable because the training scale is zero. |
| B02 · Trend | From 4, 7, 10, 13, a fixed two-step level forecast gives MAE 4.5 against 16, 19. The exact Holt linear-limit example gives 16, 19 and MAE 0. This verifies horizon arithmetic without comparing calibrated models. |
| B03 · Seasonal | Train with two four-bucket cycles and evaluate a later full cycle. Seasonal naïve MAE is 1 and level naïve MAE is 5.5. Buckets are synthetic calendar periods. |
| B04 · Intermittent | Three positives across eight exposed periods give ADI 2.667 and positive-size CV² 0.04 with the sample variance. Started at size 8, interval 2 and probability 0.5 after the first event; α and β are 0.5. Croston 3.6364, SBA 2.7273 and TSB 5.703125 are point rates. A single fixture cannot select a winner. |
| B05 · Long zero run | From occurrence 0.5 and size 10, six verified zeros give a conditional rate of 0.078125. An unobserved seventh bucket provides no probability-update evidence. Withhold qualification over the incomplete span. |
| B06 · Insufficient | One 90 m observed booking bucket surrounded by missing exposure supplies zero usable holdouts and zero verified zero-demand buckets. Keep confirmed-only. |
| B07 · Cold start | An approved comparable in pieces scaled by 0.5 gives 20, 15 and 25 pieces as a scenario. Withhold the unapproved or incompatible-meter case. |
| B08 · Limited availability | Confirmed 15 and shipped 8 gives 7 confirmed unfulfilled. Eight shipped does not measure customer demand. Demand lost before confirmation is unknown. |
| B09 · Whole-bucket match and supply | Gross 100. The 15 fulfilled and 45 open represented units consume 60. Residual is 40. Add 45 open represented and 10 open exceptional for 95 total remaining. Confirmed 55 partitions into 20 stock, 25 incoming, 6 verified uncovered and 4 unverified. A further 5 free dated stock and 5 incoming cover residual once, leaving 30 potential replenishment. Exact net remains unknown. |
| B10 · Boundaries | Gross forecasts 100 and 90 with represented orders 120 and 40 yield same-bucket residuals 0 and 50, gross planning demand 210. A separately approved forward scenario could consume only 20 more in the second bucket, leaving 30 and total 190. The original order dates do not move. Without elapsed-bucket exposure, residual is unavailable. |
| B11 · Accuracy and uncertainty | Actuals 0, 10, 0, 10 and predictions 2, 6, 1, 8 give MAE 2.25, MASE 0.421875 on the frozen training scale, WAPE 45%, bias −0.75 and WAPE unavailable for all-zero actuals. Intervals contain 3 of 4 actuals with mean width 5. Treating predictions as independent per-period available stock with no carry gives unit fill 70%, illustrating that point accuracy and service differ. |
| B12 · Exceptional correction | Observed total 70 remains preserved. A documented 30-unit exception approved at origin 5 leaves 40 routine units and a routine mean of 10. At origin 4 the exception classification was unknown and the input mean remains 17.5. |
| B13 · Rolling and later corrections | A correction backdated to period 1 but recorded in period 4 changes the visible amount from 10 to 18 only at origin 4. A separate naïve rolling sequence predicts 12 and 14 against later 14 and 16, with MAE 2. |
| B14 · Evidence precision | For all successes in independent Bernoulli blocks at a one-sided 95% confidence level, the lower bound is `0.05^(1/n)`. At 13 hits it is below 0.80 and at 14 it is 0.8074. Dependence and any miss change that inference. This is a sensitivity illustration. |

[Executable independent checks](aps-phase-3b-reference-checks.mjs) · [Forecasting model and governance design](aps-phase-3b-forecasting-design.md)

### Phase 3B.1 historical evidence references

| Case | Result |
| --- | --- |
| B15 · Revised demand and partial shipment | 100 m becomes 80 m after amendment. Two linked shipments of 10 and 20 m leave 50 m open. After cancellation, 30 m remains realized historical demand and 0 m remains open. |
| B16 · Native precedence and replay | Native 30 m plus a separate imported 20 m gives 50 m. An overlapping native copy and a repeated import identity add zero. |
| B17 · Visibility and withdrawal | At successive origins observe unknown, 100, 80 and unknown. A later approval is invisible earlier. Withdrawing a superseding correction does not restore the older revision. |
| B18 · Unit and observation granularity | 18 m converts to 3 pieces for the exact 6 m cut SKU. 19 m is incompatible. A 120 m monthly total stays monthly. Verified weekly zero is distinct from an unobserved week and a 15 m censored observation. |

These cases use independent arithmetic. The [rollback suite](../tests/aps3b-history-local.mjs) exercises the actual native replay and analytical database functions. The cases establish software behavior and do not qualify a factory forecast.
