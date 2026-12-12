# APS Phase 3E.4 · Recovery-aware production comparison

Phase 3E.4 models one selected source lot against one confirmed requirement and the same protected plan. It compares existing coverage with no new action, completing or reworking the source, manufacturing a replacement, and combining recovery with replacement. It is an internal read-only study and canonical evidence diagnostic. Existing operational completion, replacement, Quality and Warehouse controls retain authority.

## Source audit

| Source | What it can establish |
| --- | --- |
| Orders, production entries, execution runs and corrections | Original item and stock unit, exact recorded finished/unfinished quantities, effective scrap kg, execution identity and correction evidence. The run or recording does not release output. [Recording V3](production-recording-v3-phase3a.md) |
| Manufactured output, latest/applied Quality and holds | Group identities, missing operations, authorized disposition, hold and pending reconciliation. Rejects do not carry permission for rework. The controlled rework path requires a current explicit authorization. The canonical sample supplies no such authority for its rejected 2 m. [Manufactured output and Quality](manufactured-output-phase4.md) · [Existing corrective actions](production-quality-corrective-actions.md) |
| Unfinished lot, movements, receipt and completion work | Physical custody and current quantity, operation lineage, previous unapplied or already consumed portions and committed completion/replacement decisions. A completed or already committed share may contribute through its existing order only. WIP storage and later finished release/receipt are distinct events. [Warehouse and posting](manufactured-output-phase3.md) |
| Sales allocations, reservations and Planning | Stock-first coverage uses exact units, authorized assignments, reservations, linked incoming and recorded whole-shipment restrictions. Do not claim which customer absorbs a shared shortfall. Existing approved plan, resource compatibility, calendar and Maintenance remain fixed. [Phase 3A reconciliation](aps-phase-3-design.md#phase-3a-implemented-scope) · [Phase 2 checker contract](aps-phase-2-scheduling-design.md) |

The controlled evaluator binds factory, product, exact unit, source order, recording, lot and group, requirement, Quality and plan revisions, cutoff and source evidence. Stale identity or evidence withholds the result. Reconcile original quantity to present custody after completed, disposed and other unavailable portions. Subtract separate current recovery commitments and protected allocations. One physical claim cannot be debited twice. Irreversible scrap is excluded. Rejected, unfinished, already finished and executable incoming supply retain distinct classifications.

## Matched safety and benefits

- Use at most one recovery leg and one replacement leg per alternative. A supported route specifies the authorized operations, suitable center and line, separate rate, setup, increments, and fixed plus variable materials. The current bounded evaluator uses one resource per leg. It preserves protected intervals and reservations, excludes overlaps and verifies material by planned issue time. The independent checker replays the protected service and conflicts in controlled cases.
- Time from production through Quality and physical receipt is explicit. Recovery contributes only the conservative usable yield and only after supported release and receipt. Keep expected and upper-bound outputs separate. The physical scenario includes the upper-bound receipt; unresolved possible surplus withholds a recommendation. A complete shipment receives due-date credit only with supported readiness for every required line. Future scenario quantities create no current inventory or promise.
- Reuse the existing Warehouse event-time capacity engine. A source issue with authorized custody and fixed timing can reduce occupancy **within that hypothetical path**. The conservative physical replay checks the resulting dated receipts and limits independently. Without authorized issue evidence, the scenario remains unsupported. The inventory-capital calculator carries recognized WIP and identified material slices into the finished output. Existing value incurs no new acquisition or payment. The existing financial advisory and liquidity services apply separately evidenced incremental cash, reserve and Purchasing budget effects.
- Protect usable delivery first. Compare compatible complete future incremental cost where supported, or use controlled dominance across explicitly chosen operating dimensions. A cheaper late recovery does not displace a feasible on-time replacement. Savings compare two equivalents with the same service and residual requirement. Historical materials and scrap stay recorded. The compact summary exposes quantities, time and material effects only; the internal controlled cost evidence is outside general operational readers.

## Controlled references

| Case | Expected and verified result |
| --- | --- |
| REC01 | 60 m recoverable plus 40 m replacement satisfy 100 m. Compared with complete replacement, time moves from 5 h to 3 h, new material from 200 kg to 90 kg and incremental cost from 2,000 to 1,100. The differences are 2 h, 110 kg and 900. |
| REC02 | 60 m rejected without authorized rework supplies no supported recovery. Replacement remains at the full requirement. |
| REC03 | At 80% lower-bound yield, 100 eligible units contribute 80 conditional usable units. The 90 expected and 100 upper-bound outputs remain separate. The remaining requirement is 20. |
| REC04 | From 60 source units with 40 committed, a new candidate may draw at most 20. Existing incoming supply is counted once. |
| REC05 | Timely replacement outranks cheaper late recovery. |
| REC06 | 4,000 of owned WIP value carries through with zero automatic capital increase or new cash. |
| REC07–08 | Missing route or usable receipt timing keeps recovery conditional and withholds delivery coverage. Irreversible scrap stays excluded. |

## Canonical PO-0001205 and next review

The guarded local snapshot verifies active PO-0001205 and its recording and run lineage. Applied Quality revision 3 agrees with the latest revision. It shows 6 m finished and received, 2 m received into unfinished custody with one operation open, and 2 m rejected. The named lot still has 2 m available and stored. The open operation maps to a configured center with a compatible product capability. That record supplies no independently supported finishing rate or yield. No linked completion work or disposition event appeared. The allocation links still carry 11 m and 4.5 m, with 6 m physically received against the latter. The product-wide Phase 3A read shows 95 m outstanding, 25 m physically covered, 65 m incoming and 5 m unresolved. Exact net, shared allocation of recovery and dated release/receipt remain unverified. The diagnostic assigns no new recovery supply or preferred action.

The next separately authorized Phase 3E.5 may connect one verified source and one requirement to an existing, read-only Planning review. Compare the locked baseline and alternative, then measure actual issue, process, Quality, receipt, delivery, material and scrap outcomes with dated lineage. Keep expected and realized effects distinct. Require separate approval for any operational command. D7a–D7d, genuine factory evidence, populated Purchasing, workbook generation after HTTP 409 and personal review remain open.

## Industrial references

The SAP rework contract separates additional operations from original production. Its Quality scenario keeps rework and subsequent inspection visible. Dynamics 365 distinguishes nonconformance, correction and related approval. Factory Lean reuses these principles through existing protected workflows. [SAP Rework](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/34de0103497c4b80a7c7fbf6952ff971/0305b753128eb44ce10000000a174cb4.html) · [SAP rework with Quality inspection](https://help.sap.com/docs/s4hana-cloud-best-practices/rework-with-quality-management-consumer-products-6a9-tr/purpose) · [Dynamics 365 nonconformance and correction](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/tasks/create-process-non-conformance)
