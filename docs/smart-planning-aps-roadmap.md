# Smart Planning APS roadmap and acceptance criteria

**2 December 2026 · Groups 1–7 and APS 1A–1C owner-approved**

The [Phase 0 specification](smart-planning-aps-phase-0.md) records the owner’s requirements. The [compatibility audit](smart-planning-aps-architecture.md) maps each area to implementation evidence, risks and owner decisions. [Phase 1A](aps-phase-1a-combined-order-foundation.md) and [Phase 1B](aps-phase-1b-combined-production.md) are complete. The owner accepted **Phase 1C — Changeover Standards** and approved its pilot qualification policy. **Phase 1D — Startup and Restart Standards** is [accepted for its reviewed implementation](aps-phase-1d-startup-restart-design.md#18-final-owner-review), with final presentation refinements complete. The canonical installation includes Planning discovery and the verified readiness correction. The live Planning drawer and controlled walkthrough are available. Numerical policy, activation and genuine plant validation retain separate gates. APS Phase 2 recommendation review is installed locally. The controlled committed scheduling trial and restoration passed. The owner accepted the overall visual design and the requested final refinements are implemented.

## Existing roadmap dependencies

| Work | Current evidence | APS dependency |
|---|---|---|
| Group 4 Planning and Maintenance | Owner-accepted and checkpointed at `ed235fa5ec7c6d95578947bd269c8d0aad10443d`. It includes the unified queue, scheduling, late starts and Gantt stability. | Preserve those workflows. APS adds advisory proposals around the current Planning and Maintenance commands. |
| Group 5 Quality and UI | F13/F16 were owner-accepted on 19 November 2026. The approved checkpoint `e0d8af7cd39dca6a0e932a51cfc67d6f007aee8a` was pushed and verified. | Preserve live Finished quantity, the exact Quality formula, protected audit and autocomplete scope. |
| Group 6 Lean | Complete and owner-accepted, including Group 6A, all seven Group 6B controlled scenarios, and the Group 6C F37 multi-order report. Live improvement effectiveness still lacks comparable operating evidence. | Reuse accepted Lean evidence. APS 1–2 should preserve the source records used by F37. APS 5 comparisons still require comparable operating evidence. |
| Group 7 | Owner accepted the integrated validation scenarios, the G7a targeted gaps in Groups 1B, 1C, 2 and 3, comprehensive Shift Handover, and the F37-style Factory Floor order selector. | Acceptance gate met on 25 November 2026. Preserve the accepted workflows in APS. |
| Staged release | Broad regression, security and whole-site validation are separate. Existing hosted parity is unverified in this audit. | Local APS work does not activate, deploy or reconcile hosted environments. Any later rollout needs its own approval. |

The approved F37 visual identity is shared by the Lean report and Factory Floor selector and remains the reference for a future Planning Gantt redesign. PO-0000298 retains the unresolved 0.16 kg historical custody. Live Lean improvement effectiveness still needs comparable operating evidence. The [Production Bottleneck Detection and Throughput Improvement objective](#future-objective-production-bottleneck-detection-and-throughput-improvement) remains future work.

## Implementation sequence and gates

Use the [Operations Research and Industrial Engineering methodology](operations-research-methodology.md) to build the model record and evidence for each authorized capability. The [phase mapping](operations-research-methodology.md#roadmap-application) covers Phase 1C setup standards, Phase 1D startup and restart standards, APS 2 scheduling, inventory optimization, Lean comparison, and future bottleneck detection. These evidence expectations operate within the existing phase gates and approved Phase 0 rules.

Apply the mandatory [Visual First, Text Minimal — Simple by Default, Detailed on Demand policy](design/FACTORY_LEAN_DESIGN_SYSTEM.md#mandatory-visual-first-design-policy) and its acceptance checklist to every new or modified interface in the remaining APS phases. Keep warnings, decision evidence, quantities, and units available at the appropriate point in the workflow.

| Phase | Bounded scope | Entry and acceptance |
|---|---|---|
| APS 0 | Business rules, existing contracts, possible architecture, low-fidelity experience, evidence and owner decisions. | Ready for review. Resolve the applicable open business questions before approving a phase. The underlying code and data stay as observed. |
| APS 1 | Configurable characteristics and transitions, startup and restart estimates, and combined-order foundation for pipe extrusion. | Groups 6 and 7 must be completed and owner-accepted. Obtain separate APS 1 authorization. Apply approved D1, D2a and D3. Prove exact specification identity, explicit zero versus unknown, directed/overlapping rules, one physical recording and conserved allocation. Recommend resolving lineage first, then delivering transition and allocation changes in separate focused slices within APS 1. |
| APS 2 | [Controlled committed trial complete](aps-phase-2-scheduling-design.md#committed-controlled-scheduling-trial). Two exact placements applied atomically, concurrent approval was rejected and both orders were restored. The Engineering release was hypothetical and withdrawn. | Retain the 8-order, 3-line, 2-second envelope, checked dispatcher and physical safeguards. The combined review is complete. Genuine plant validation remains pending. |
| APS 3 | Demand coverage, forecast qualification, time-phased physical limits, independent financial constraints and justified optional stock integration. | [Phase 3A visually accepted](aps-phase-3-design.md#final-phase-3a-visual-acceptance). Preserve confirmed-demand coverage. Phase 3B forecasting, 3C warehouse capacity, [3D financial architecture](aps-phase-3d-financial-architecture.md) and [3E recovery-aware coverage, optional stock and solver integration](aps-phase-3-design.md#phase-3e--recovery-aware-demand-coverage) retain separate activation gates. D6 and D7 remain open where applicable. |
| APS 4 | Repair-driven replanning, active run extension under approval, Sales inquiry/amendment and Purchasing recommendations. | Accept APS 3 and approve D4–D8 as applicable. Prove no write from proposals, a credible repair reference, correct alert escalation, no double reservation and guarded partial or uncertain outcomes. Existing execution and purchase release remain separate actions. |
| APS 5 | Existing Lean integration for proposal comparison, plan versus actual, adoption measurement and estimate proposals. | Accept APS 4, use accepted Group 6 evidence and confirm the F37 integration boundary. Approve D9. Show comparable cohorts with evidence, original/revised/actual lineage, and honest separation of time savings, capacity recovered and cash. Never update standards automatically. |
| APS 6 | Integrated pipe extrusion scenarios and owner acceptance. | Accept all preceding phases. Run the signed scenario matrix in the canonical environment under its approved data rules. Exercise essential concurrency, stale approvals, idempotency, permissions, EN/AR and RTL, mobile, and existing operational regression. Review hosted release separately. |

This sequence needs no automatic reordering. A dependency from a later phase can be investigated early through documentation, contracts and read-only evidence. Implementation stays behind its owner-approved gate.

## Phase 3 design review · 3 December 2026

The owner authorized discovery. The [review design](aps-phase-3-design.md), [source and data-readiness audit](aps-phase-3-data-audit.md), [independent reference cases](aps-phase-3-reference-calculations.md), [model register](mathematical-model-register.md#phase-3-design-review-registry) and [research sources](scientific-reference-register.md#phase-3-discovery-references) record the result. Phase 3 proposes confirmed-demand netting, stock-first coverage, dated warehouse/capital checks, bounded optional lots and reuse of Phase 2 dispatch and scheduling. D6 and D7 proposals retain earlier approved policy and await owner review. The canonical runtime was offline during this discovery. Live data readiness, implementation, migrations, activation, operations and checkpoint approvals retain their separate gates.

### Phase 3B forecasting design · ready for review

The [read-only demand audit](aps-phase-3-data-audit.md#phase-3b-demand-history-audit), [forecasting design and D7 decisions](aps-phase-3b-forecasting-design.md), and [independent B01–B14 cases](aps-phase-3-reference-calculations.md#phase-3b-forecasting-reference-cases) establish the next design handoff. APS1B-PIPE has one booking day and no eligible holdouts. Keep confirmed-only planning until a qualified plant cohort exists. Review the source and ownership proposal, qualification and expiry policy, analytical import approvals and same-bucket match rule before approving implementation. Phase 1C registration and Phase 1D numerical policy retain their separate gates.

### Phase 3B.1 historical foundation · checkpointed

[Phase 3B.1 implementation and installed migration](aps-phase-3b1-history-foundation.md) covers versioned Sales demand, spreadsheets, reconciliation, approval and withdrawal. The canonical fixture stays confirmed-only. The owner approved weekly buckets, a configurable 12-week initial horizon and weekly review. Isolated synthetic evidence may support an independently authorized Phase 3B.2 development and verification slice. Genuine plant evidence and approved qualification policies govern plant qualification and operational Planning influence.

### Phase 3B.2 native-first descriptive analysis

The owner authorized descriptive demand analysis with weekly buckets and the existing shared worker. Optional imported and native evidence share the same typed, versioned read contract. Basic Planning starts immediately and remains available throughout evidence collection, descriptive analysis and future evaluation. The 30-day configurable readiness review establishes a review milestone. Future qualification, activation and automatic adoption retain distinct decisions. See the [permanent learning policy](operations-research-methodology.md#progressive-learning-and-safe-fallback) and [registered future work](strategic-feature-register.md#progressive-learning-follow-on-capabilities).

The approved 3B.2 migration is installed locally. The shared worker automatically persisted 17 native-only scope results and preserved them across restart. APS1B-PIPE stays confirmed-only. [Local verification and evidence limits](aps-phase-3b-forecasting-design.md#phase-3b2-descriptive-demand--implementation-candidate)

The native coverage and demand semantics correction is installed locally. The prospective source journal and native weekly eligibility reuse the shared worker. Gross bookings, as-of net orders, signed revision activity and requested delivery are shown separately. Compatible approved registration imports have their own descriptive population. Genuine source authority and elapsed eligible weeks remain prerequisites for live positive-coverage verification. Phase 3B.3 will compare gross bookings, net demand and requested-delivery forecasting targets under separate authorization before any target is selected. [Correction and evidence](aps-phase-3b-forecasting-design.md#native-coverage-and-order-registration-correction--awaiting-local-migration-approval)

Phase 3B.3A now has experimental fitting, frozen chronological inputs, matched baseline comparisons and later untouched holdout evaluation. The private shared-worker migration is installed locally. Phase 3B.3B should start with independent product qualification, calibrated uncertainty and lead-time cumulative demand comparisons. Genuine plant evidence governs qualification. Operational publication, Planning integration, forecast consumption and inventory optimization require separate approval. [Phase 3B.3A contract](aps-phase-3b-forecasting-design.md#phase-3b3a-experimental-forecasting-foundation)

## Phase 1D and Phase 2 acceptance record

The owner completed the combined visual review. These links retain the walkthrough and evidence. Open the walkthrough and use **Review case** to step through evidence and learning, qualification and publication, scrap-only adoption, and correction with Basic Planning fallback. Review elapsed-to-stability, physical blocked time and scrap separately. Select **Overlapping startup and changeover** to inspect combined occupancy. [English walkthrough](http://127.0.0.1:29721/aps-changeover-demo?view=restart&case=lifecycle&lang=en) · [Arabic RTL walkthrough](http://127.0.0.1:29721/aps-changeover-demo?view=restart&case=lifecycle&lang=ar)

The balanced [numerical qualification policy](aps-phase-1d-startup-restart-design.md#12-proposed-warm-restart-qualification-policy) needs explicit confirmation before registration. The verified context, approved comparator, and prospective validation boundaries are absent, so the policy remains unregistered. Advanced Planning and automatic adoption remain disabled. Phase 2 shadow integration reads the existing Phase 1D advisory and does not change its implementation or approval status.

### Phase 2 advisory reference

- Open http://127.0.0.1:29721/?view=planning
- Expand Schedule advisory.
- Select APS1B-L1 and APS1B-L2.
- Select PO-0001197, PO-0001199, PO-0001201, and PO-0001205.
- Choose Compare schedules.
- Review the approved plan, conventional dispatch, optimized candidate, excluded orders, and missing input warnings.

Technical development is authorized. The recommendation approval and prospective occupancy migrations are installed locally. The exact committed trial passed under the owner's controlled release protocol. New live recommendations still require their own applicable evidence and approval. The reviewed designs and refinements are recorded in the [combined checklist](aps-phase-2-scheduling-design.md#combined-phase-1d-and-phase-2-owner-review-checklist). The owner authorized this checkpoint. Optional activation and Phase 3 require separate authorization.

## Canonical continuous integration

Use one canonical local repository, database, preview, shared worker architecture and integrated application. Use modular code and isolated automated tests. Retire disconnected or duplicate paths once the canonical equivalent is verified. Shadow mode is a temporary validation stage inside Planning. Fix earlier phase gaps locally when needed for approved integration and record material changes. Deferred visual acceptance does not block independently authorized work. Maintain the owner review checklist and keep plan application, activation, permanent migrations, Git checkpoint, push, deployment and hosted work subject to separate authorization. [Development policy](../AGENTS.md)

Phase 1B preserves the existing manual Min/Max replenishment suggestion and Warehouse confirmation. Under the future APS 3 policy, maximum stock is a ceiling. Replenishment recommendations require their own evidence and justification.

The [master product roadmap](product-roadmap.md) and [Strategic Feature Register](strategic-feature-register.md) record future dependencies on APS setup standards, scheduling baselines, material projections, repair-driven replanning and Lean comparison. These associations remain provisional. Record data confidence and model evidence in the [Mathematical Model Register](mathematical-model-register.md) as individual models are authorized.

The [Phase 1C acceptance record](aps-phase-1c-changeover-standards.md#final-owner-acceptance-and-pilot-registration), [scientific references](scientific-reference-register.md) and [independent calculations](aps-phase-1c-reference-calculations.md) document the implementation and verification. Numerical policy registration awaits the first verified transition context and prospective cutoffs. Controlled operational evidence supports the local workflow. Genuine plant validation remains pending. Advanced Planning and automatic adoption remain disabled. Phase 1D, the APS solver and full SMED retain their separate scope gates.

## Future objective: Production Bottleneck Detection and Throughput Improvement

Owner-approved product goal, 24 November 2026. Phase assignment and implementation require separate approval. The existing Group 6, Group 7 and APS gates still apply.

- **Lean continuous improvement.** Use operating evidence such as actual output, run time, queues or WIP, blocking and starvation, changeovers, downtime and scrap where available. Consider product mix, demand and comparable operating conditions before attributing a throughput constraint to a machine, line or stage. Show the evidence, gaps and uncertainty when several constraints are plausible. Carry supported findings through the existing root-cause, corrective-action and effectiveness workflow. Estimate practical gains in good output per unit of time for the affected flow, with assumptions visible. Verify gains against comparable before-and-after operating evidence and check whether the constraint moved elsewhere. Keep estimated gains distinct from measured results.
- **Smart Planning capacity assumptions.** Keep configured rates and theoretical capacity separate from observed feasible throughput by product, line and operating conditions. Evidence-backed estimates may inform future APS proposals as explicit assumptions with their source and uncertainty visible. Weak evidence leaves capacity uncertain. Any future change to an approved capacity standard follows the existing approval rules. An observed constraint alone cannot change an approved plan or turn an estimate into committed capacity.

## Visual UX Audit & Simplification

The [mandatory UI workflow](../.agents/skills/factory-lean-ui/SKILL.md) and [operational component catalog](design/FACTORY_LEAN_DESIGN_SYSTEM.md#operational-component-catalog) govern new and modified screens. The Phase 1D and Phase 2 work supplies current populated reference captures. A future platform-wide audit remains separately scoped.

After completing the current planned development phases, review all existing Factory Lean pages against the Visual First and One Order — One Visible Reference policies. Use the [UX backlog review scope](../UX_POLISH_BACKLOG.md#visual-ux-audit--simplification) to identify practical improvements and rank them by usability and operational benefit. Existing phase gates remain in effect. Present the proposed redesigns for owner acceptance before implementation and preserve approved business rules, data integrity, permissions, accounting, and functionality.

## Group 7 consolidated checklist for owner approval

- Reconcile Groups 1–6 against CURRENT-HANDOFF.md, their approved issue lists and verified acceptance reports. Record the owner acceptance or remaining evidence for each item. Obtain approval of the consolidated checklist before testing. Compare older and newer entries by date and scope.
- Walk the approved Sales, Planning, Floor, Quality, Warehouse and Purchasing workflow across linked demand, material issue and return, shift handover, recording, Quality and physical receipt/dispatch. Verify exact units, stock/custody conservation, retries, permission denials and audit lineage. Keep the unresolved 0.16 kg custody for PO-0000298 intact unless physical evidence and separate authorization support reconciliation.
- Cover approved machine status, disruptions, safe transfer/return, the unified maintenance queue, drag/drop, late starts, plan and timeline protection, and approved Lean evidence and review flows. Verify EN/AR, RTL, desktop/mobile and the approved UI, including the Group 5 forms after acceptance. Use the authorized existing environment and preserve owner data.
- Include the owner-approved G7a checks. Review Group 1B material permissions, corrections, returns and parent/item labels. Review Group 1C delivery, next-shift reservation, handover, consumption and custody protection. Review Group 2 Start/Finish status and critical/noncritical stops. Review outstanding Group 3 timeline labels, machine details and busy/incompatible alternative denials. Use targeted revalidation in place of further historical sign-off searches. Group 6 owner scenarios and F37 retain their separate scope.

## Principal risks and required safeguards

| Risk | Required evidence before enabling affected work |
|---|---|
| Combined production diverges from Sales or duplicate accounting occurs | One demand amount per purpose and consistent balances across reservations, authorized execution, corrected Quality, partial Warehouse receipt and dispatch. Test protected conflicts and retries, including two child allocations competing for the same accepted supply. Audit current scalar origin consumers and both legacy and activated receipt paths. |
| A proposal appears feasible from incomplete or inconsistent inputs | Permission-scoped complete snapshot, timestamps and revision checks across calendar, Maintenance, line capabilities, stock and demand. Check side effects of every reused reader. Missing verified mandatory input must surface as unknown or blocked for that check. |
| Approval overwrites a running, pinned or conflicting plan | Reuse protected admission and reasoned overrides. Prove dependent changes revalidate together, preserve revisions, and fail cleanly on stale input. Independent execution events and locks remain authoritative. |
| Configuration mistakes disguise missing transition knowledge or reuse incompatible equipment | Version source and precedence. Model explicit zero, directed rules and overlapping intervals. Preserve mandatory cleaning, safety checks, tool availability and exact product identity even on a zero-duration transition. |
| Opportunity consumes customer buffer, storage or money | Time-based occupancy and capital checks, credible demand and exit dates, explicit agreement for changed commitments, and a safe operating end to the opportunity. New policy cannot retroactively rewrite actual ledgers. |
| Lean claims gain without comparable evidence | Keep the conventional baseline and assumptions, approved revision and actual records independent. Attribute probable improvements only when supported. Missing exposure, supply cost or historical demand remains visible. |

## Owner decisions

On 22 November the owner confirmed customer allocations first, required replenishment second and optional stock last. APS-only repair exclusion and the configurable 12-hour and seven-day defaults are approved. The first delivery-buffer trial uses case-by-case planner approval with disclosed impact. The inventory cost basis, transit treatment, missing-cost safeguard and Group 7 boundary are also recorded in this package. D1a–D3d and G7a are approved in the specification and owner decision register. The remaining decisions below are deferred to the applicable gate.

| ID | Decision for the owner | Affected gate |
|---|---|---|
| D4 | Current authoritative/explicitly authorized commitment and verified lead time approved for Phase 2. Requested dates remain optional and soft. Stability wins over marginal setup/scrap when service ties. First-trial buffer use requires case-by-case planner approval. Default buffer, urgent-order authority and later numeric tolerances remain deferred where not already configured. | APS 2–4 |
| D5 | Identify what makes a repair ETA credible, who confirms recovery or a safe point, and when pins or reservations may be overridden. APS-only exclusion and the configurable 12-hour and seven-day defaults are approved. | APS 2–4 |
| D6 | Define physical occupancy units, location limits, WIP/staging inclusion, shipment evidence and overflow authority. Approve remaining valuation details, including the base-currency conversion source and date, WIP/manufacturing cost components, ownership date evidence, estimate review and opening breach recovery. Apply the approved costing defaults and missing-cost rules in the specification. | APS 3 |
| D7 | Define required versus optional stock targets, acceptable estimated time to sale and stop boundary for uncertain micro-stops, minimum forecast coverage, seasonality and stockout signals. Who can select or override the comparable product, exclude exceptional demand, import history and enable mandatory data checks? | APS 3 |
| D8 | Who may commit a quote, modify quantity or deadlines, permit partial or early delivery, reallocate custom stock, authorize safe extension and approve material/purchase or planning changes? Define alert severity thresholds, recipients, and what constitutes a material changed alert. | APS 4 |
| D9 | Confirm the F37 implementation boundary and evidence needed from Group 6. Define conventional comparison assumptions, matched cohorts, forecast accuracy metrics, attribution threshold and authority for approving Lean improvement targets. Keep D3a authority for setup and restart standards. Confirm what costing evidence supports a savings claim. Group 7 follows the confirmed scope above. | APS 5–6 |

## Future acceptance scenarios

These are synthetic acceptance cases for the authorized implementation phases. Exact values below illustrate repeatable assertions. The suite must capture proposal, authorized outcome and ledger deltas separately.

| Case | Expected result and critical check |
|---|---|
| S01 · Three customers share products | Customers A/B/C request common P and at least one different specification. Usable, unallocated P covers part of confirmed demand once. Approved priority, deadline and age determine customer coverage for the rest. Allocation retains every Sales line and unit. Different specifications stay separate. The initial trial requires the same verified recipe revision. Undated demand ranks after dated orders of the same priority and is flagged for Sales follow-up. |
| S02 · Combined output and short acceptance | Produce a single P run with customer allocations of 40, 35 and 25 units ordered by the approved policy. If 60 good units are accepted, the first receives 40, second 20 and third 0 of accepted coverage. Reserve the eligible 40/20 incrementally upon Warehouse receipt and respect complete-shipment requirements. Authorized Planning staff may adjust undelivered coverage without changing a customer commitment. Require Sales approval if a commitment changes. A reduced or rejected share does not release future reservations twice. When customer allocations are filled, remaining accepted output covers required replenishment before optional stock. |
| S03 · Zero-downtime cut length | Pipe lengths A/B retain distinct product identities. A configured qualified line explicitly shows zero downtime and zero transition scrap, while an unconfigured line shows unknown. Any mandatory verification keeps its true effect. |
| S04 · Direction and overlap | Compare white→black with black→white using unequal configured time and scrap. Apply the most specific approved applicable rule without double-counting and flag unresolved conflicts. Tasks are sequential unless approved for parallel execution with available resources and satisfied prerequisites. Same-device blocking tasks serialize. Unknown or conflicting specifications remain apparent. |
| S05 · Startup and restart | After a weekly shutdown propose cold startup. After planned Maintenance or breakdown propose the configured recovery estimate where applicable, even for identical product. An uninterrupted shift change creates neither. Allow an initial engineering estimate without historical data and improve it with actual evidence. Forecast history creates zero actual events and the measured startup kg stays within measured Scrap. |
| S06 · Delivery buffer | Compare conventional days 2/4 versus combined day 3 against day-4/day-6 deadlines. Show A’s one-day buffer and B’s three days, both on time, with supported duration or scrap savings. An authorized planner approves use case by case after seeing impact. A minor gain with material risk stays unapproved. |
| S07 · Split across lines | Two genuinely eligible lines share remaining demand. Show duplicated setup/restart cost and typed quantity per line. Incompatible rate or a hold blocks that candidate. Actual execution independently respects each line lock. Combined coverage never exceeds remaining demand. A Planning override may waive the configured economic minimum only. Equipment limits and valid production increments still apply. |
| S08 · Active run extension | A confirmed same-product request joins an existing safe active run after permission, stock, capability, other-customer deadlines and constraints are rechecked. No phantom restart or reset of previous actual work. Denied or stale extension leaves the approved revisions and commitments intact. |
| S09 · Optional stock until weekly shutdown | Continue A when justified without jeopardizing B. Actual shutdown expires unfinished optional quantity. Keep actual inventory, evaluate required replenishment independently and do not reopen the expired quantity automatically. |
| S10 · Urgent order displaces optional stock | Present credible urgency and earliest safe stop. On authorized change, reduce the optional unproduced remainder, preserve actual output and commitments, and retain reason and actor. Normal replenishment follows approved policy. |
| S11 · Unknown repair | Exclude affected capacity from APS future proposals with explicit uncertainty and no synthetic return date. Existing confirmed reservations/history remain. Manual Planning continues its current warning and retains its existing protections. |
| S12 · Confirmed repair | With credible estimates compare wait/transfer/split and effects. On confirmed recovery refresh options including recovered capacity. The affected party sees a materially changed alert once. No automatic handback. Preserve real start/stop/recovery history. |
| S13 · Future-effective financial reduction | For a JOD factory, 100,000 JOD applies until the approved date, then 70,000 JOD. The configurable seven-day financial transition and 12-hour operational protection are separate controls. Include owned in-transit inventory and project other confirmed purchases from ownership transfer. Receipt and RM-to-WIP-to-finished conversion do not add the same value again. Label approved estimates and withhold certification if material costs remain unknown. Flag an opening breach with feasible recovery and keep unrelated planning available. |
| S14 · Warehouse peak | Show stock exceeding physical capacity mid-horizon despite an acceptable closing balance. Keep disputed or assumed shipment distinct and compare product maxima separately. Unsupported units or missing capacity cannot appear as a passed active check. |
| S15 · New comparable product | Retain source, adjustment and effective period for owner-selected comparable demand. Replace progressively with verified history and show uncertainty. Confirmed orders already represented in the forecast count once. |
| S16 · No reliable history | Baseline manual planning and confirmed order planning remain usable. Optional-demand recommendations are absent without approved evidence. Incomplete optional data limits quantified benefits and an enabled mandatory check stays unverified. |
| S17 · Order quantity and date changes | A quote requests earlier readiness without reservations. Confirmation rechecks. On amendments net stock before increasing work, reduce only eligible unproduced quantity, preserve historical commitments and shipped records, and require authorized change to the approved plan. Custom surplus stays restricted until authorized. |
| S18 · Accounting conservation and retry | Replay the same approved request and race two candidates. One physical output entry, one applicable consumption, one scrap measurement and one receipt movement per physical event remain. Ownership moves only through its writer. Partial receiving and authorized Quality corrections keep original evidence and avoid surplus or negative reservation. |
| S19 · Plan/revision/actual | Capture original and revised approved intervals and assumptions, then record an independent execution difference with actor/reason. Lean/F37 can distinguish their timelines and show missing evidence honestly. Historical plan remains available after each later revision. |
| S20 · Setup and imports | A permitted department sees only its inputs. Duplicates, overlapping periods and incompatible units are reported before acceptance. An imported period changes analytics only and posts no stock or production history. |
| S21 · Permissions, Gantt and basic usability | Exercise authorized versus denied reads and approval, safe retry after stale snapshot, EN/AR keyboard/touch/RTL, labels and exact duration through pan/zoom, distinct Maintenance bars and concise explanations. Basic manual work and one-screen technician recording remain usable when APS is off. |
| S22 · Credible Lean comparison | Use equivalent demand, availability, product mix and constraints for reference/proposal and before/after. Classify idle time from insufficient demand separately. Recovered hours and estimated savings remain distinct from realized financial impact. Tests cover unknown evidence and authorized changes to estimates. |

### Phase 3B.3B reliability gate

The [reliability foundation](aps-phase-3b-forecasting-design.md#phase-3b3b-reliability-and-qualification-foundation) implements cumulative-demand comparison, empirical uncertainty and a frozen prospective study contract. The private ledger and deadline correction passed local integrated acceptance. Confirmed-only Planning remains the fallback. Phase 3B.4, forecast consumption and operational policy require separate approval.

### Phase 3B.3C shadow usefulness gate

The [deterministic shadow evaluation](aps-phase-3b3c-shadow-evaluation.md) verifies matched scenarios, same-bucket consumption and conservation on synthetic evidence. A canonical read-only diagnostic withholds comparison where inputs or genuine forecast evidence are unavailable. Next, verify one approved cohort's prospective opening snapshot and compare the conventional reference with Basic Planning before evaluating actual service and inventory effects.

### Phase 3B.3D canonical capture gate

The [canonical snapshot and comparator](aps-phase-3b3d-canonical-opening.md) verify read-only capture and agreement for bounded rules. The local QA cohort remains incomplete for genuine evaluation. Resolve custody, dispatch, lead time and active work mapping, then freeze an authorized prospective study when comparable evidence exists.

### Phase 3B.3E evidence reconciliation and continuation

The [forecast foundation closure](aps-phase-3b3e-evidence-reconciliation.md) preserves confirmed-only Planning and the prospective ledger. Qualification and Phase 3B.4 remain evidence and authorization gates. Phase 3B.3E is separate from APS Phase 3E production opportunity optimization.

### Phase 3C.1 Warehouse capacity foundation

[Phase 3C.1](aps-phase-3c1-warehouse-capacity.md) implements versioned physical inputs, event-time peaks and a guarded read-only baseline. Synthetic calculations and canonical readiness checks passed. Basic Planning retains its confirmed-demand rules. The next slice requires one measured and reconciled zone and verified physical arrivals and departures. Keep capacity advisory until D6a, D6b and the physical portion of D6d have separate approval.

[Phase 3C.2](aps-phase-3c2-warehouse-capacity-evidence.md) passed installed acceptance for versioned Warehouse settings, opening reconciliation and source-linked attribution in a separate demo scope. The canonical Warehouse remains unconfigured.

[Phase 3C.3](aps-phase-3c3-warehouse-advisory.md) closes the bounded Warehouse foundation. The read-only Planning advisory distinguishes baseline, incremental receipt impact, pre-existing breaches and capacity-only alternatives. Genuine measured scope and authoritative movement coverage remain pending.

### Phase 3D financial sequence

The [approved simplified sequence](aps-phase-3d-financial-architecture.md#development-sequence) is 3D.1 exact valuation, 3D.2 simplified settings and estimated costs, 3D.3 periodic liquidity, then 3D.4 integrated advisory. [3D.1](aps-phase-3d1-capital.md) is complete. The [3D.2 settings and estimates](aps-phase-3d2-financial-settings.md) passed installed local acceptance. The detailed invoice, settlement and separate budget modules were superseded. 3E and separately evidence-gated 3B.4 remain in the roadmap.

### Phase 3E.1 production opportunity evaluation

[Phase 3E.1](aps-phase-3e1-production-opportunity.md) adds the controlled single-lot evaluation and live evidence-gap diagnostic. The next bounded slice is read-only authoritative run continuity and expiry review after separate approval. Recovery of unfinished or rejected output remains a separate later opportunity path.
