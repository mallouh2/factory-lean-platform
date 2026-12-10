# APS Phase 3D · Financial & Working Capital Optimization

On 10 December 2026 the owner expanded Phase 3D to include operational liquidity and Purchasing affordability. This supersedes the Phase 0 cash-flow exclusion. Full accounting, a general ledger, banking, taxation systems and payment execution remain outside scope. Mandatory policy and confidential access need separate approval.

## Development sequence

| Slice | Scope |
| --- | --- |
| 3D.1 | Exact, read-only inventory valuation and time-phased invested capital. |
| 3D.2 | Accounting-owned costing, ownership evidence, currency, FX and dated capital-ceiling configuration. |
| 3D.3 | Time-phased cash-flow and liquidity calculation, including reserve revisions and alternative timing. |
| 3D.4 | Reconciled invoices, receivables, payables, commitments and settlement evidence. |
| 3D.5 | Budget commitments and affordable Purchasing decisions. |
| 3D.6 | Integrated financial advisory for Planning and Purchasing candidates. |

Phase 3E production opportunity optimization and independently evidence-gated Phase 3B.4 forecasting activation retain their own gates.

## Independent decision measures

Invested inventory capital is the recognized value of owned inventory. Physical Warehouse capacity measures space and other physical limits. Accounts receivable and payable track unsettled customer and supplier or other amounts after payments, credits and adjustments. Unrestricted cash and dated liquidity measure available funding, while a Purchasing budget authorizes spending within an approved scope and period. Purchasing affordability is supported incremental commitment within all applicable budget, liquidity and other financial limits over its payment horizon. Net working capital uses approved current asset and liability definitions. Inventory, revenue, profit, receivables, available cash and realized savings each require distinct evidence.

## Future liquidity and Purchasing contracts

- Use a versioned event timeline: `Cash(t) = opening unrestricted cash + supported inflows through t − supported outflows through t`. Bind opening, event identities, exact amounts, currency, revisions, cutoff and scope. Keep actual, projected, conditional and unavailable values distinct. Exclude restricted cash. Count financing only with evidence of accessible limits, approvals, drawdown, interest and repayment terms. Avoid counting actual settlements in both opening and the forward timeline.
- Inflows include collections of outstanding invoices, deposits, supported future Sales collections, other authorized receipts and confirmed financing drawdowns. Outflows include invoiced and uninvoiced Purchasing obligations, deposits, planned purchases, payroll, utilities, rent, maintenance, spares, applicable taxes, financing repayments and other supported expenses. Support dated recurring and one-time obligations independent of production and Purchasing.
- Reconcile a single obligation lineage from requisition through approval and the active purchase commitment, invoices and payments. Track remaining uninvoiced commitment, invoiced balance and actual settlements separately. Allocate deposits, installments, milestones, multiple invoices and partial payments. Preserve cancellations, credits and adjustments with immutable source identities, revisions and idempotent reconciliation. Apply corresponding lineage from Sales through deposit, delivery, invoice, collections and cancellations or credits.
- Separate invoice and contractual due dates from expected payment and collection intervals and actual settlement. A dispute, overdue invoice or unconfirmed Sales order requires explicit evidence before its timing can support a forecast. Compare a supported baseline and adverse timing such as later collections and earlier payments. Preserve ambiguous order within a period and require timing support before crediting a receipt against an outgoing obligation. Missing material evidence prevents a positive feasibility conclusion.
- Accounting may authorize a versioned dated minimum liquidity reserve. Disclose current available cash, lowest dated balance, first reserve breach, first negative balance, maximum funding gap, ending balance and the candidate delta over the payment horizon. Evaluate funding and rescheduling options only with supported amounts, timing and authority. Reserve and negative-cash breaches are distinct.
- Version optional Purchasing budgets by factory and organizational scope, period, currency, commitment-recognition policy and approval. Report consumed, outstanding committed and uncommitted budget. Preserve approved transfers and adjustments. Evaluate quantity, on-hand and committed supply, customer and production needs, price, deposits, payment schedule, existing obligations, other expenses, supported collections, liquidity reserve, budget, capital ceiling and physical capacity independently. Compare full, fractional and split purchases or payments, alternate supplier terms and production timing only where supported, protecting customer obligations and approved work.
- DSO, DPO, DIO and `CCC = DIO + DSO − DPO` require compatible Accounting definitions, periods, balances and flow denominators. They supplement dated liquidity analysis when supported.

## Evidence, authority and interface

Reuse authoritative operational evidence. Future inputs can come from manual entry, a controlled spreadsheet import, an existing accounting or ERP system, or Accounting-approved openings and estimates. Reconcile origin, revisions, effective and availability dates, duplicates, scope and approval. Keep ownership, inventory valuation and settlement source identities distinct. A credit purchase may recognize inventory before payment. Payroll settlement and capitalizable manufacturing recognition may have different dates. Dispatch can remove inventory before collection. Internal transfers have no inherent cash effect.

Accounting owns financial evidence and policy. Future authorization must distinguish view, prepare, edit, approve, import, reconcile and activate, with factory membership, effective person grants and audit. Purchasing sees authorized budget and commitment information. Planning receives the minimum authorized result, such as affordability or its blocker. Payroll, bank and individual balance detail need independently authorized disclosure. Phase 3D.1 has an internal calculator and fixture diagnostic, without a new operational reader, grant or UI.

Future UI leads with available cash, expected inflows, upcoming payments, lowest projected balance, reserve, remaining budget, affordability, invested inventory and permitted actions. Use a simple event-time chart with actual, projected, estimated and unknown states, meaningful breach colors and evidence on demand. Incomplete evidence cannot receive a green compliance state. Apply English, Arabic RTL, Western digits and responsive layouts.

## Independent future liquidity cases

Amounts in one illustrative currency. Assumed timing is part of each result. Missing material amount, funding availability or timing prevents supported affordability outside these assumptions.

| Case | Independent calculation and result |
| --- | --- |
| CF01 | Inventory 500,000 and receivables 300,000 produce no supported collections before payment. Cash before the candidate is `100,000 − 30,000 − 40,000 − 10,000 = 20,000`. An immediate 25,000 payment leaves −5,000. Funding of 5,000 avoids a negative balance and 25,000 preserves the 20,000 reserve. |
| CF02 | A verified or independently supported collection of 120,000 before the candidate leaves `20,000 + 120,000 − 25,000 = 115,000` after the candidate. Collecting afterward gives the same ending balance and an intervening −5,000 shortage. |
| CF03 | From a supported 100,000 purchase commitment, 60,000 invoiced and 20,000 allocated and paid leaves `60,000 − 20,000 = 40,000` invoiced payable and `100,000 − 60,000 = 40,000` uninvoiced, for 80,000 outstanding before further adjustments. |
| CF04 | A supported purchase of 25,000 leaves `100,000 − 25,000 = 75,000` authorized budget. Immediate payment leaves `15,000 − 25,000 = −10,000` headroom relative to the cash reserve. |
| CF05 | An already-owned 40,000 raw-to-WIP transfer preserves 40,000 in invested capital. Additional acquisition and cash effects attributable to the transfer are both zero. Separate obligations retain their own dates. |
| CF06 | As of the same opening instant, unrestricted cash is `100,000 − 40,000 = 60,000` when restrictions are supported. Full bank balance is insufficient evidence of available funds. |

## Next bounded slice

3D.2 should first confirm explicit Accounting decisions for approved costing methods and components, base currency, FX and recognition sources, estimate expiry, scope, confidentiality and authority. Start with one accountable, reconciled opening and cost evidence route, versioned definitions and a factory-wide capital ceiling. Derive the smallest persistent design after reviewing existing contracts. Seek separate exact-hash approval for any necessary migration. D6 remains open. See the [scientific register](scientific-reference-register.md) and [valuation contract](aps-phase-3d1-capital.md).
