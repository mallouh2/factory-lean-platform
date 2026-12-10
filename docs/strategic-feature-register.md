# Factory Lean strategic feature register

**Approval recorded 28 November 2026.** Each ID below has status **Approved future objective**. Existing workflows named below are starting points for discovery. Future capabilities, algorithms and integrations remain unimplemented under this approval. All phase associations are provisional and subject to dependency review and separate owner approval. No current APS gate or approved business rule changes.

Before implementation, verify the current Factory Lean workflow, research the proposed scientific basis and comparable products, define the applicable model and fair baseline, and obtain approval for scope, data, success thresholds and operational safeguards. Separate mathematical verification, software verification and validation against factory evidence. Competitor names are research leads. Record official evidence, product scope and access conditions before making capability or parity claims. See the [existing competitor evidence register](PRODUCT_DIFFERENTIATORS.md#competitor-evidence-register).

## APS Phase 1C checkpoint

The owner accepted [Phase 1C changeover standards and continuous learning](aps-phase-1c-changeover-standards.md#final-owner-acceptance-and-pilot-registration) on 30 November 2026. Phase 1C supplies versioned standards and timing evidence for FL-SF-05, and applies the provenance, evidence eligibility and uncertainty principles of FL-SF-12. All 18 strategic objectives retain their approved future status and separate implementation gates. Controlled verification and the approved pilot policy leave genuine plant validation pending.

## APS Phase 1D and Phase 2 checkpoint

Accepted startup/restart standards and finite-capacity scheduling supply controlled evidence for future FL-SF-01, FL-SF-03, FL-SF-05 and FL-SF-12 work. These foundations preserve prospective versus observed evidence, independent feasibility checking and explicit approval. They do not implement the 18 separate objectives or authorize Phase 3. Plant qualification, uncertainty inputs and solver scalability beyond the tested envelope stay open. [APS roadmap](smart-planning-aps-roadmap.md)

## APS Phase 3 design review

The 3 December 2026 [design](aps-phase-3-design.md) records proposed dependencies and controlled reference cases. FL-SF-01 may reuse same-input schedule, occupancy and capital comparisons. FL-SF-02 and FL-SF-03 may reuse qualified demand uncertainty, dated shortage evidence and scenario checks. FL-SF-04 may reuse the evidence gate for optional stock opportunities without equating them with verified Lean improvements. FL-SF-12 may reuse versioned evidence, stockout/missingness and cost readiness. FL-SF-16 may reuse links from approved material availability to bounded lot and run proposals. The other registered objectives retain their existing scopes and gates. These connections are design proposals. Live data readiness, separate feature implementation and activation remain open.

The [Phase 3B design review](aps-phase-3b-forecasting-design.md) specifies cohort qualification and shadow outcomes for FL-SF-02, input and coverage confidence for FL-SF-12, and validated same-input scenarios for FL-SF-01 and FL-SF-03. These dependencies remain proposed. The local fixture withholds forecasting. The [installed Phase 3B.1 foundation](aps-phase-3b1-history-foundation.md) establishes source and approval controls for this design. Isolated synthetic verification and genuine plant qualification remain distinct.

The [Phase 3C Warehouse advisory](aps-phase-3c3-warehouse-advisory.md) supplies a bounded matched physical-capacity comparison for future FL-SF-01 and FL-SF-03 work. Canonical measurements, complete movement coverage and independently verified Planning feasibility remain gates for plant use. The controlled comparisons establish neither realized operating benefits nor financial value.

### Future Phase 3E dependency · Recovery-aware demand coverage

[Phase 3E recovery requirements](aps-phase-3-design.md#phase-3e--recovery-aware-demand-coverage) extend FL-SF-01 with same-input recovery versus replacement options, FL-SF-02 and FL-SF-03 with verified release and due-date feasibility, FL-SF-08 and FL-SF-11 with approved rework and lot lineage, and FL-SF-12 and FL-SF-16 with supply certainty and dated material checks. Compare eligible finished stock, existing incoming supply, feasible unfinished completion, Quality-approved rework and replacement subject to service, costs, space and capital. Each link is a future dependency within the existing feature scope.

### Progressive learning follow-on capabilities

- **Learned minimum and maximum inventory policy** relates to FL-SF-01, FL-SF-03 and FL-SF-12. Compare candidates with the approved policy on matched demand, replenishment lead-time variation, manufacturing and lot constraints, stockout evidence, service, inventory coverage, verified holding costs, physical capacity and invested capital. Use chronological evidence or appropriate simulation. Keep maximum inventory a ceiling. Report proposed parameter changes, modeled inventory and capital effects, and measured results separately. The relevant future APS slice governs mathematical implementation and activation.
- **Shared Learning and Smart Features** extends FL-SF-12. Register Basic mode, collecting evidence, learning, evaluating, insufficient evidence, ready for activation, activated, and reassessment required. Explain applicable contexts and evidentiary progress, and support management by exception with proportionate notifications. Material evidence-backed changes in demand characteristics are a future analytical exception. A separate dashboard, generalized activation and automatic notifications remain future work.

### Outcome-oriented performance reporting

The owner approved these future benefit categories on 8 December 2026. Preserve existing feature gates and evidence requirements.

| Benefit categories | Related objectives |
| --- | --- |
| Production time saved, reduced downtime, shorter changeover and startup | FL-SF-04, FL-SF-05, FL-SF-06, FL-SF-07 |
| Reduced scrap and material waste, improved production throughput | FL-SF-04, FL-SF-06, FL-SF-08 |
| Improved delivery reliability | FL-SF-01, FL-SF-02, FL-SF-03 |
| Improved inventory utilization, reduced inventory holding requirements, released working capital | FL-SF-01, FL-SF-03, FL-SF-16 |
| Verified financial benefits where measurable | FL-SF-08, FL-SF-09, FL-SF-12 |

Benefit reporting needs comparable baseline performance, expected and realized improvements shown separately, a measurement period, relevant operating context, and explicit evidence limitations. Preserve the difference between simulation, observed operational improvements, and verified financial benefits. Dashboard and calculation implementation require separate approval. [Design guidance](design/FACTORY_LEAN_DESIGN_SYSTEM.md#outcome-oriented-performance-reporting)

## A. Operations Research and decision support

### FL-SF-01 — What-If Analysis (priority)

- **Value and basis.** Compare additional shifts, overtime, equipment purchases, capacity changes, breakdowns, demand changes and rate improvements. Compare delivery, throughput, costs, waste and resource requirements. Research discrete-event simulation, scenario analysis and sensitivity analysis. Leads include Siemens Plant Simulation and AnyLogic.
- **Reuse and prerequisites.** Planning, Maintenance constraints and F37 evidence. Needs frozen plan and baseline versions, demand, operating rates, calendars, downtime and approved costs. Candidate research after APS 2 baseline evidence, with comparison integration near APS 5 or later.
- **Acceptance and gate.** Reproduce the same outputs from the same assumptions, expose tradeoffs and uncertainty, and verify that scenario runs leave approved plans intact. Approve the initial scenario set, comparable baseline and investment assumptions before development.

### FL-SF-02 — Predictive Delivery Risk

- **Value and basis.** Anticipate customer delays and present evidence-backed mitigation. Research calibrated forecasting and time-to-delivery estimation. Leads include Siemens Opcenter APS and Kinaxis.
- **Reuse and prerequisites.** Sales delivery-risk warnings, capacity, stock readiness, production performance and disruption evidence. Needs timestamped commitments, materials, plan revisions and outcomes. Candidate after APS 4 replanning evidence, with validation near APS 5 or later.
- **Acceptance and gate.** Backtest lead time, missed delays, false alerts and calibration against a simple baseline. Withhold reliable-probability claims without calibration and retain planner approval for mitigations. Approve target warning horizon, alert burden and evidence minimum.

### FL-SF-03 — Robust Scheduling

- **Value and basis.** Compare nominal schedules with alternatives that withstand realistic disturbances. Research robust and stochastic optimization, sensitivity analysis and simulation. Leads include Siemens Opcenter APS and Asprova.
- **Reuse and prerequisites.** APS 2 scheduler baseline once available, Maintenance and F37 disturbances, and protected plan revisions. Needs credible variation in durations, disruptions and demand. Candidate after APS 2 and APS 4 evidence.
- **Acceptance and gate.** Compare schedules on identical disruption scenarios and disclose nominal performance, feasibility and resilience tradeoffs. Approve disturbance ranges, risk tolerance and evaluation criteria before choosing a solver or model.

## B. Lean manufacturing and continuous improvement

### FL-SF-04 — Improvement Opportunity Engine (priority)

- **Value and basis.** Rank the highest-impact improvements using Pareto, bottleneck evidence, effective losses, root causes, corrective actions and effectiveness. Research Theory of Constraints and loss attribution. Leads include Vorne XL and Evocon.
- **Reuse and prerequisites.** Lean Analysis, Downtime, root-cause reviews, action and effectiveness records, and the approved bottleneck objective. Needs comparable operating exposure, evidence quality and attribution rules for overlapping losses. Candidate for a future Lean increment aligned with APS 5 evidence.
- **Acceptance and gate.** Reconcile ranked losses to source evidence, deduplicate overlapping opportunities and separate estimated recoverable capacity from measured results and realized savings. Approve ranking measures and acceptable exposure before implementation.

### FL-SF-05 — SMED (priority)

- **Value and basis.** Analyze changeovers with Single-Minute Exchange of Die. Classify internal downtime tasks and external tasks possible during operation. Identify preparation, safe parallel work and standardization. Leads include Vorne XL and Tulip.
- **Reuse and prerequisites.** APS 1C setup standards, existing standards approval and operational timing evidence. Needs timed tasks, resources, prerequisites and safety restrictions. Candidate for follow-on Lean work after versioned APS 1C standards.
- **Acceptance and gate.** Validate activity classification and duration with operators, prove safe parallelism and comparable improvement, and link verified changes to authorized, effective-dated APS standards. Approve observation scope and classification criteria.

### FL-SF-06 — Short Interval Control (priority)

- **Value and basis.** Surface significant within-shift deviations and support timely correction and escalation. Research short-interval control and visual management. Leads include Vorne XL and MachineMetrics.
- **Reuse and prerequisites.** Factory Floor, production recording, Shift Handover and F37. Needs approved shift targets, actual time-stamped events, interval coverage and action ownership. Candidate for a future Lean increment using existing shift workflows.
- **Acceptance and gate.** Verify meaningful deviations appear promptly, missing observations remain visible, actions carry through handover and planned targets stay intact. Approve intervals and escalation thresholds with Production and avoid duplicate entry.

### FL-SF-07 — Golden Run / Best Demonstrated Performance

- **Value and basis.** Identify repeatable high performance under documented product, line, recipe, speed, quality, scrap, stability and downtime conditions. Research stratified benchmarking and process capability. Leads include Seeq and MachineMetrics.
- **Reuse and prerequisites.** Execution, Quality, loss evidence and versioned engineering standards. Needs comparable runs and enough exposure across conditions. Candidate after evidence accumulation and APS 5 comparisons.
- **Acceptance and gate.** Hold out later runs to check repeatability, surface coverage and outliers, and update planning estimates or standards only through authorized approval. Approve cohort rules and evidence sufficiency.

## C. Financial impact and improvement economics

### FL-SF-08 — Cost of Poor Quality (priority)

- **Value and basis.** Rank financially supported costs of scrap, rework, returns, extra inspection and other applicable quality losses. Research quality-cost accounting, activity-based costing and Pareto analysis. Leads include ETQ and MasterControl.
- **Reuse and prerequisites.** Quality dispositions, scrap, Lean causes, rework, receipt and return evidence. Needs approved cost bases, currency and auditable attribution. Candidate for Lean economics once valuation inputs are verified, with APS 3 costing dependencies where applicable.
- **Acceptance and gate.** Reconcile amounts to authorized evidence, expose missing costs and prevent duplicate attribution. Approve accounting scope, estimates and cost treatment with the owner before financial claims.

### FL-SF-09 — Cost of Inaction

- **Value and basis.** Estimate avoidable future loss from recurring problems and compare corrective-action investment, expected benefits, implementation costs and payback. Research engineering economics, counterfactual comparison and sensitivity analysis. Leads include Evocon and Vorne XL for loss-to-action workflows.
- **Reuse and prerequisites.** Improvement Opportunity Engine, Cost of Poor Quality and Lean action/effectiveness records. Needs recurring loss exposure, adoption and effectiveness assumptions, cost evidence and comparison horizon. Candidate after FL-SF-04 and FL-SF-08.
- **Acceptance and gate.** Publish assumptions and uncertainty and distinguish modeled benefit, recovered capacity and realized cash. Approve horizon, cost basis and investment decision rules.

## D. Statistical quality and traceability

### FL-SF-10 — Statistical Process Control (SPC)

- **Value and basis.** Identify abnormal variation early using suitable control charts, sampling, process stability and capability analysis. Leads include Minitab and InfinityQS.
- **Reuse and prerequisites.** Quality inspections, approved specification revisions and product/line context. Needs sampled dimensions or process measures, measurement-system evidence and rational subgroups. Candidate for a future Quality increment.
- **Acceptance and gate.** Validate alerts on known stable and shifted series, distinguish statistical control limits from engineering specification limits, and withhold capability claims without a suitable stable process. Quality approves measurement methods, sampling and response rules.

### FL-SF-11 — Batch and Lot Traceability

- **Value and basis.** Identify affected products and customers by following raw materials through Production, Quality, Warehouse and deliveries. Research manufacturing genealogy and lot reconciliation. Leads include Autodesk Fusion Operations and MRPeasy.
- **Reuse and prerequisites.** Existing custody, WIP/source lots, manufactured receipts and Sales dispatch traceability. Needs verified material/lot links, split/merge semantics and corrections history. Candidate for a future traceability increment after an actual gap audit.
- **Acceptance and gate.** Demonstrate upstream and downstream traceability through splits, merges and partial shipments, preserving unknown links and exact quantities. Approve retention, scope and access requirements before extending the data contract.

## E. Data confidence and mathematical reliability

### FL-SF-12 — Data Confidence Engine (cross-cutting)

- **Value and basis.** Show evidence, provenance, freshness, measurement coverage and uncertainty for each recommendation. Distinguish missing, outdated, estimated, manually entered, imported and measured inputs. Research measurement-system analysis, data lineage and uncertainty propagation. Leads include Seeq and AVEVA PI System for evidence handling.
- **Reuse and prerequisites.** Revisioned standards, production evidence and existing permission/audit contracts. Needs source ownership, timestamps, coverage, provenance and rules for the decision at hand. Apply the requirement throughout authorized APS and Lean work. Phase and scope of any shared engine remain open.
- **Acceptance and gate.** Missing inputs stay unknown, estimates remain identifiable and insufficient data prevents unsupported feasibility, optimality or savings claims. Approve sufficiency rules per decision and record them in the [Mathematical Model Register](mathematical-model-register.md).

## F. Workforce, operational standards and instructions

### FL-SF-13 — Skills Matrix

- **Value and basis.** Identify current staff qualifications and authorized equipment/process capabilities, with optional workforce-aware planning. Research competency matrices and skill-constrained resource assignment. Leads include AG5 and Poka.
- **Reuse and prerequisites.** Employees, permissions and equipment configuration. Needs qualification ownership, evidence, validity and availability. Candidate workforce foundation before FL-SF-17 uses labor constraints.
- **Acceptance and gate.** Respect expiry, privacy, individual access and approved qualifications. Approve data minimization, ownership and visibility. A skill record alone grants no application permission.

### FL-SF-14 — Digital Work Instructions

- **Value and basis.** Provide approved product-, equipment- and process-specific instructions with relevant images, documents and video. Research standard work and human factors. Leads include Tulip and Poka.
- **Reuse and prerequisites.** Products, routing, equipment, Factory Floor and current permissions. Needs instruction ownership, versioning, effective dates and language assets. Candidate future operational-standards increment.
- **Acceptance and gate.** Show the applicable approved version at point of use and recover historical versions. Approve publication roles, localization and scope before rollout.

### FL-SF-15 — Digital Checklists

- **Value and basis.** Support startup, production, changeover, Quality and Maintenance checks with minimal technician input. Research standard work and error-proofing. Leads include Tulip and SafetyCulture.
- **Reuse and prerequisites.** Existing Factory Floor, startup recording, Quality, Maintenance and Shift Handover. Needs approved checks, triggers, exception handling and role ownership. Candidate with or after FL-SF-14's versioned standards.
- **Acceptance and gate.** Demonstrate completion and exceptions in existing workflows without duplicate entry. Approve which checks are required, what they can block and who owns the evidence.

## G. Advanced planning constraints

### FL-SF-16 — Material Dependency Explorer

- **Value and basis.** Visualize shortages, affected orders and customer deadlines with feasible mitigation options. Research BOM and time-phased material dependency analysis. Leads include MRPeasy and Autodesk Fusion Operations.
- **Reuse and prerequisites.** Product recipes, Production Stock, reservations, purchasing and Sales commitments. Needs authoritative custody, receipts, incoming dates, units and substitution rules. Candidate after APS 2 material feasibility and APS 3 projections.
- **Acceptance and gate.** Trace a shortage to its affected work and dates, respect existing reservations and show stale or uncertain supplies. Approve allowed mitigation and substitution scope.

### FL-SF-17 — Labor and Tooling Constraints

- **Value and basis.** Account for qualified labor, shared molds, tooling, fixtures and limited equipment. Research cumulative/disjunctive scheduling and resource assignment. Leads include Siemens Opcenter APS and Asprova.
- **Reuse and prerequisites.** APS line/calendar capability, Maintenance availability and FL-SF-13. Needs resource calendars, eligibility, compatibility, safety and concurrency constraints. Candidate extension after the APS 2 baseline and validated workforce/tooling data.
- **Acceptance and gate.** Verify no simultaneous overbooking and explain blocked schedules. Approve authoritative data owners and which restrictions are hard, soft or outside the trial.

### FL-SF-19 — Financial & Working Capital Optimization

**Owner-approved scope · 10 December 2026.** Evaluate inventory capital, unrestricted liquidity and Purchasing budget and affordability as distinct constraints beside physical Warehouse capacity. Accounts receivable, payable and net working capital retain separate measures. [3D.1 valuation](aps-phase-3d1-capital.md) is a controlled, read-only foundation. 3D.2–3D.6 cover configuration, liquidity, financial evidence, budget and integrated advisory in the [approved sequence](aps-phase-3d-financial-architecture.md#development-sequence). Accounting authority, confidential access, D6 and activation are outstanding decisions.

## H. Industrial connectivity

### FL-SF-18 — IIoT and Machine Connectivity

- **Value and basis.** Research automatic capture of machine states, counts, speed, downtime and relevant process measurements. Evaluate OPC UA, MQTT or other suitable protocols and industrial event reconciliation. Leads include MachineMetrics and Evocon.
- **Reuse and prerequisites.** Production recording, machine state, Downtime and manual input. Needs equipment/site inventory, reliable time and signal mapping, security boundaries and operating ownership. Candidate for a separate future connectivity pilot.
- **Acceptance and gate.** Validate sensor coverage and reliability against independent observations, reconcile delayed or repeated events and retain manual operation. Approve plant integration, security, validation and data ownership before connecting a machine.

### Forecasting dependencies · Phase 3B.3A

Support FL-SF-02 and FL-SF-12 through [as-of demand and matched experimental baselines](aps-phase-3b-forecasting-design.md#phase-3b3a-experimental-forecasting-foundation). For FL-SF-01 and FL-SF-03, future comparisons require independently measured stock, service and feasibility effects in matched scenarios. Deduplication of forecast demand against confirmed customer orders is an explicit future dependency. Durable experimental processing is installed locally. Assess forecast quality over replenishment lead times and evaluate inventory and delivery outcomes as separate future dependencies. Operational adoption, inventory optimization and financial claims remain deferred.

### Reliability dependencies for FL-SF-01, FL-SF-02, FL-SF-03 and FL-SF-12

[Phase 3B.3B](aps-phase-3b-forecasting-design.md#phase-3b3b-reliability-and-qualification-foundation) provides experimental reliability and uncertainty contracts. The local ledger and deadline correction passed focused integrated acceptance. A later shadow comparison must measure service, delivery reliability, shortages, inventory exposure, capacity and cost on a common baseline. Operational adoption requires a separate decision.

[Phase 3B.3C](aps-phase-3b3c-shadow-evaluation.md) implements the bounded synthetic comparison for FL-SF-01, FL-SF-02, FL-SF-03 and FL-SF-12. Authoritative lead time, calibrated forecast evidence, Basic Planning parity and measured operational attribution remain gates. Forecast influence, inventory policy changes and cost or benefit automation remain deferred.

[Phase 3B.3D](aps-phase-3b3d-canonical-opening.md) provides a bounded QA capture and rule-level comparator for these features. Full Basic Planning parity and genuine attributed benefits still require approved operating mappings and prospective evidence.

[Phase 3B.3E](aps-phase-3b3e-evidence-reconciliation.md) completes the bounded forecast evidence foundation. Warehouse capacity can now be considered on its own physical evidence and approval path. Forecast qualification and benefit attribution remain pending.
