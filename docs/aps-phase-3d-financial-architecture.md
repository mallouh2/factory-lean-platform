# APS Phase 3D · Simplified financial planning

On 10 December 2026 the owner approved a simplified operational financial scope. Accounting can enter approximate inputs so small factories can assess investment in inventory, essential liquidity and Purchasing affordability. The earlier detailed six-slice plan is superseded. Cash-flow analysis stays in scope as a bounded planning estimate. General ledger, invoice and settlement management, bank transactions, payroll and tax accounting, loans, detailed overhead allocation, approval hierarchies, financial statements, bank connections and multiple accounting integrations remain outside scope.

## Development sequence

| Slice | Scope |
| --- | --- |
| 3D.1 | Completed exact, read-only invested inventory valuation foundation. |
| 3D.2 | [Optional financial settings, periodic expectations and estimated item costs](aps-phase-3d2-financial-settings.md). |
| 3D.3 | Simplified period-by-period cash flow, reserve and liquidity projection. |
| 3D.4 | Integrated advisory for Planning and Purchasing decisions. |
| 3E | Production opportunity optimization. |

Phase 3E production opportunity optimization and independently evidence-gated Phase 3B.4 forecasting activation retain their own gates.

## Independent decision measures

Invested inventory capital is the recognized value of owned inventory. Physical Warehouse capacity measures space and other physical limits. Accounts receivable and payable track unsettled customer and supplier or other amounts after payments, credits and adjustments. Unrestricted cash and dated liquidity measure available funding, while a Purchasing budget authorizes spending within an approved scope and period. Purchasing affordability is supported incremental commitment within all applicable budget, liquidity and other financial limits over its payment horizon. Net working capital uses approved current asset and liability definitions. Inventory, revenue, profit, receivables, available cash and realized savings each require distinct evidence.

## Future liquidity and Purchasing contracts

- `Projected cash = opening available cash + expected inflows − expected obligations − incremental candidate cash requirements`. Use current unrestricted cash and future unsettled amounts in the active approved revision. Keep periodic collections and other inflows, supplier or committed Purchasing payments, operating expenses and explicit one-time obligations. A one-time amount belongs outside the period aggregate, and aggregate obligations exclude settled amounts already reflected in opening cash.
- When evidence only supplies weekly or monthly totals, disclose intra-period ordering assumptions. Use supported timing for dated amounts and retain uncertainty about when other cash becomes available. Separate the minimum reserve from zero cash, and report lowest supported balance, funding shortfall, ending position and missing evidence. An unknown amount, incomplete period or uncertain order prevents a confirmed affordability result.
- The entered remaining Purchasing budget is an independent optional constraint. Compare a candidate's incremental purchase with remaining budget and liquidity over the relevant horizon. Identify amounts already included in aggregate commitments and count them once. Held inventory, receivables and operating income do not establish available cash. Internal stock transfers and capitalized manufacturing cost produce no automatic cash movement.
- Phase 3D.4 can return estimated inventory impact and capital headroom, incremental cash required, Purchasing headroom, expected liquidity, and practical warnings or evidence gaps. Show the authorized minimum result to the planner or buyer. Advisory results retain existing approval paths for customer work, scheduling and Purchasing, and never initiate a transaction.

## Evidence, authority and interface

Accounting owns the optional inputs. One authorized save records actor, effective date, planning period and revision. Restrict sensitive settings, costs and detailed evidence with effective factory membership and grants. Approximate planning valuation, certified Accounting valuation and unknown valuation retain distinct evidence. Inventory quantities come from existing operational sources, with explicit ownership confirmation and incomplete coverage visible. Existing FX evidence rules remain available for certified input. Future accounting summaries or spreadsheets can supply the same compact inputs. Microsoft Dynamics 365 documents manual and imported external forecast entries, which supports this source option without bringing its account administration into Factory Lean. [External data in cash forecasts](https://learn.microsoft.com/en-us/dynamics365/finance/finance-insights/external-data-in-cash-flow)

The settings workspace leads with cash, reserve and optional limits, with cash expectations, estimated costs and ownership on demand. Future advisory can show amount, warning and next decision with supporting detail on demand. Use English, Arabic RTL, Western digits and responsive layouts. An estimate can guide review while evidence and activation prerequisites remain visible.

## Independent future liquidity cases

Amounts in one illustrative currency. Assumed timing is part of each result. Missing material amount, funding availability or timing prevents supported affordability outside these assumptions.

| Case | Independent calculation and result |
| --- | --- |
| CF01 | Inventory 500,000 and receivables 300,000 produce no supported collections before payment. Cash before the candidate is `100,000 − 30,000 − 40,000 − 10,000 = 20,000`. An immediate 25,000 payment leaves −5,000. Funding of 5,000 avoids a negative balance and 25,000 preserves the 20,000 reserve. |
| CF02 | A verified or independently supported collection of 120,000 before the candidate leaves `20,000 + 120,000 − 25,000 = 115,000` after the candidate. Collecting afterward gives the same ending balance and an intervening −5,000 shortage. |
| CF03 | From a 100,000 purchase commitment, 60,000 invoiced and 20,000 paid leaves `60,000 − 20,000 = 40,000` invoiced plus `100,000 − 60,000 = 40,000` uninvoiced. Accounting enters 80,000 outstanding in the relevant future periods. Factory Lean needs the reconciled aggregate, with the underlying invoices and allocations maintained at their source. |
| CF04 | A supported purchase of 25,000 leaves `100,000 − 25,000 = 75,000` authorized budget. Immediate payment leaves `15,000 − 25,000 = −10,000` headroom relative to the cash reserve. |
| CF05 | An already-owned 40,000 raw-to-WIP transfer preserves 40,000 in invested capital. Additional acquisition and cash effects attributable to the transfer are both zero. Separate obligations retain their own dates. |
| CF06 | As of the same opening instant, unrestricted cash is `100,000 − 40,000 = 60,000` when restrictions are supported. Full bank balance is insufficient evidence of available funds. |

## Next bounded slice

After installed 3D.2 acceptance, 3D.3 should deliver a pure, bounded comparison from one active financial settings revision. Project weekly or monthly balances, use an explicit conservative intra-period timing assumption, retain unknowns, distinguish reserve shortfall from negative cash, and support one separately justified incremental candidate. Check CF01–CF06 before integrating advice. There is no liquidity evaluator in 3D.2. See the [scientific register](scientific-reference-register.md) and [exact valuation contract](aps-phase-3d1-capital.md).
