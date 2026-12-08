# Factory Lean Design System

**Authoritative operational design standard · 2 December 2026**

Use the approved application design and existing tokens across departments. Historical brand, marketing and 3D proposals retain separate approval. The [required UI workflow](../../.agents/skills/factory-lean-ui/SKILL.md) keeps implementation, evidence and future owner-approved patterns aligned.

## Approved interface policies

### Mandatory Visual-First Design Policy

**Visual First, Text Minimal — Simple by Default, Detailed on Demand.** Owner-established on 26 November 2026. This policy applies to every new or modified Factory Lean screen, component, report, and workflow, including the remaining APS phases. It takes effect independently of V1 visual direction and token approval. Follow the existing [UX Simplicity Standard](UX_SIMPLICITY_STANDARD.md) for operational patterns.

- Make the current situation, its operational consequence, and the next permitted action understandable at a glance. Use short, precise labels. Remove repeated wording and duplicate information.
- Use compact charts, progress bars, timelines, status indicators, diagrams, or icons where they improve comprehension, operational efficiency, or decision quality. Use consistent meanings for status, series, and interactions across the platform. Use readable text, symbols, or patterns alongside color for important information. Avoid decorative graphics and representations that exaggerate, distort, or conceal the underlying data.
- Keep essential warnings, blockers, approvals, and exact quantities with their units visible at the point of decision. Preserve access to source evidence, history, and explanations. Put secondary detail behind a clearly labeled disclosure. Use a table when precise comparison or review is easier that way.
- Keep the number of cards, charts, icons, colors, and nested scroll areas low. Use purposeful spacing and a clear reading order. Reduce unnecessary interactions and repeated manual entry by reusing verified context. Retain actions and confirmations required for operational safety.
- Preserve accessible names, keyboard and touch access, readable contrast, accurate units and scales, and honest treatment of missing or uncertain data. Keep approved business rules, permissions, accounting, and functionality intact.

#### Action first and results first

Put the primary operational action in the initial view. Keep analysis, administration, and configuration behind intentional navigation or disclosure. Lead analytical views with outcomes people can act on, understandable charts, and measures relevant to their work. Keep models, statistical calculations, diagnostics, and detailed provenance on demand. Show decision explanations, blockers, uncertainty, and evidence limitations where they affect action.

| Audience | Information to lead with |
| --- | --- |
| Technicians | Current tasks, next permitted actions, and blocking reasons |
| Engineers and planners | Recommended decisions, constraints, operational explanations, and improvement opportunities |
| Managers | Performance, production losses, waste, delivery reliability, and improvement results |
| Owners | Operational and financial benefits |
| Technical specialists | Detailed calculations, model diagnostics, evidence provenance, and validation results |

#### Outcome-oriented performance reporting

Future performance views may report production time saved, reduced downtime, shorter changeovers and startups, reduced scrap and material waste, improved throughput and delivery reliability, better inventory utilization, reduced inventory holding requirements, released working capital, and verified financial benefits where measurable. Show baseline performance, expected improvement, realized improvement, measurement period, relevant operating context, and evidence limitations. Label simulation and estimates explicitly. Claim realized outcomes only from verified evidence. Apply the [strategic feature register](../strategic-feature-register.md#outcome-oriented-performance-reporting).

#### Visual-first design acceptance checklist

- Can users understand the current situation within a few seconds and recognize the required or next permitted action immediately?
- Would a visual explain anything more clearly than the current text, while preserving exact values, units, and warnings?
- Can users request secondary details when needed and still reach the evidence required for their task?
- Can they complete the same task with fewer interactions or less repeated entry while retaining required safeguards?
- Are layout, density, and scrolling practical with realistic data volumes?
- Does the result work in English and Arabic RTL on desktop and mobile, including keyboard and touch use?
- Do the inspected screenshots show Western digits, isolated numeric runs, clear unit placement, accessible legends and honest scales under realistic volumes?
- Are loading, missing data, errors, changed selections and reduced motion usable in the actual browser?

### Operational hierarchy and disclosure

Visual First, Text Minimal. Simple by Default, Detailed on Demand. Fast to Understand, Easy to Operate. Clear Visual Hierarchy. Progressive Configuration. Consistency Across Departments. One Order — One Visible Reference. Use the approved palette and typography for a clean, restrained workbench. Favor the decisive value, a visible next action and enough spacing to scan a full shift's records.

| Pattern | Default behavior |
| --- | --- |
| Header and sections | Give the page one title and a short context line when needed. Separate sections by spacing, a heading or a subtle surface. Keep the Gantt and work queue accessible without opening advanced tools. |
| Actions, selection and filters | Give each task one primary action and neutral secondary actions. Show selected line/order counts beside the action and retain selections during search. Use native labels and visible focus. Show blockers near the action. |
| KPI and comparison | Put the value above source or status. Use tabular numerals and the KPI scale. Give conventional duration, recommended duration, absolute change and percentage equal visual prominence. Show percentage only with comparable evidence and a valid denominator. Use neutral status for a tie, and label regressions and unknowns. |
| Warnings and approvals | Use info for verified context, amber for conditions and red for critical errors. Pair color with text, consequence and action. Show approval state and retain required reasons, permissions and explicit application. |
| Tables, forms and drawers | Keep essential columns and inputs in view. Use stable visible references, exact units, responsive tables/cards and one scrollable dialog body. Reuse Field and Dialog. Keep secondary evidence reachable. |
| Empty, loading and error | Distinguish empty selection, missing evidence, permission, loading and service failure. Keep the layout stable and show the next action. Disable duplicate submissions while waiting. |
| Charts and timelines | Use bars for comparisons, lines for trends, Gantt for schedules, timelines for verified occupancy, progress for completion and Pareto for measured cumulative impact. Preserve scale and uncertainty. Provide legends and hover, keyboard-focus and tap detail. |

Use existing chart and semantic tokens. Schedule comparisons use approved blue, neutral dispatch, teal/green optimized, amber protected work and violet maintenance. Use bounded segments for supported setup/restart occupancy. Show restart blocking, changeover, shared time and unique occupancy with a clear legend or equation. Compute the union from supported intervals and keep elapsed time to stability separate. Pair any changed-order symbol with a plain-language legend. Place an interactive count beside comparison metrics for protected and other excluded work, with order references and reasons on demand. Where the source only provides aggregate time, keep the component activities unresolved. For OEE, loss, scrap, throughput, qualification readiness and improvement comparisons, retain the unit, evidence coverage and comparable exposure.

Use existing motion tokens for brief control, selection and result feedback. Keep application motion restrained. State and geometry remain readable with reduced motion. Reuse existing behavior for disclosures, drawers, loading and results.

### Operational component catalog

Use [approved application UI](APPROVED_APPLICATION_UI.md), the [live tokens](../../src/styles/design-tokens.css) and the [populated visual references](#aps-visual-reference-evidence).

| Use | Implementation and visual reference |
| --- | --- |
| KPI, evidence confidence, readiness and explicit zero | [OperationalMetric](../../src/components/OperationalMetrics.tsx) in the [startup/restart walkthrough](http://127.0.0.1:29721/aps-changeover-demo?view=restart&case=lifecycle&lang=en). |
| Before/after, time saved, percentage, scope and warnings | [Planning advisory](../../src/features/PlanningAdvisory.tsx) in [Planning](http://127.0.0.1:29721/?view=planning). |
| Shared-axis Gantt, protected work, Maintenance and occupancy | [OperationalTimeline](../../src/components/OperationalTimeline.tsx). Approved [Plan vs. Actual](../../src/features/PlanActual.tsx) governs planned/actual comparison, time scale and selected-order details. |
| Production progress and current execution | [Factory Floor](../../src/features/FactoryFloorV2.tsx). Retain authoritative planned and actual totals, status and readiness. |
| Selection, tables, search, forms and dialogs | [Shared UI](../../src/components/ui.tsx), [Planning workbench](../../src/features/ProductionPlanning.tsx) and the advisory scope selector. |
| Review, evidence and approvals | [Planning advisory](../../src/features/PlanningAdvisory.tsx), the existing decision form and Planning History in the order editor. |
| Operational quantity reconciliation and drill-down | [Demand Coverage](../../src/features/DemandCoverage.tsx) in [Planning](http://127.0.0.1:29721/?view=planning&coverage=c785063a-2e2c-4eba-a081-53beb4921d3c), using `OperationalMetric`, a compact totals table and inline order evidence. See the [reconciliation pattern](#operational-quantity-reconciliation-and-drill-down). |
| Guided data import | [Demand History](http://127.0.0.1:29721/?view=sales&history=1) in Sales. Use the [guided data-import pattern](#guided-data-import) for future imports. |
| Loss signals and improvement evidence | Reuse Lean and Downtime patterns. Distinguish Pareto frequency and impact and show exposure limitations. |

### Operational quantity reconciliation and drill-down

- Lead with large summary metrics for the decision, including the exact quantity and unit, the supported share when the denominator is comparable, and any unverified conclusion. Report timing confidence separately.
- Use a proportional bar for mutually exclusive quantities. Show the quantities in text and conserve the denominator. Apply semantic emphasis with a named discrepancy and its exact value. Use an explicit zero when observed and unknown when supporting evidence is missing.
- Use a compact table for recurring operational records. Keep the visible reference, linked quantity, supported quantity, discrepancy, status and relevant timing scannable. Include totals for the same population and unit. Keep historical rows with zero current coverage outside current supply totals.
- Provide one keyboard- and touch-accessible disclosure per record. Use a visible control, expanded state and focus indicator. Keep customer links, posted receipts, target revisions and timing limitations in the selected record. Use grouped quantities or short evidence tables in place of undifferentiated lists.
- Preserve table headers and numeric associations at narrow widths, with the reference and status first. Use locale-appropriate short labels and units, Western digits and isolated numeric runs and references in RTL. Verify populated desktop and mobile layouts, keyboard operation and reduced motion.

### Guided data import

- Keep the ordinary records view usable on arrival. Offer one prominent import action. In the import flow, put file selection first, offer a blank template for real source data and label demonstration files as synthetic.
- Number the steps and identify the current step with text and an accessible state. Preserve entered work when navigating Back. Offer recognizable column matches and unique authoritative product matches as reviewable suggestions. Flag uncertain matches and require review before validation. Distinguish dates present in the file from the explicitly confirmed source coverage period.
- Summarize validation with interactive counts and text cues. Use success for passed validation, amber for mapping or review, red for rejected and neutral for duplicate. A proportional bar may summarize mutually exclusive categories that account for every row. Keep coverage gaps, verified zero, censored evidence and recorded demand distinct.
- Show each affected source row, relevant original values, reason and remedy. Provide direct recovery where supported. Revalidate after any correction and preserve source lineage. Explain disabled actions beside their controls. Keep validation, saving for approval, publication and qualification visually distinct.
- Support keyboard, touch, English and Arabic RTL at 390 px. Keep labels and visible focus when the table reflows. Use Western numerals and isolated references, and honor reduced-motion preferences.

### APS visual reference evidence

Capture populated comparisons and lifecycle states on the canonical preview for English desktop, Arabic RTL desktop and narrow mobile. Review changes at realistic volumes and keep screenshots outside the application bundle. The approved application and F37 Gantt govern operational examples. Historical Figma and marketing concepts remain exploratory. See the [checkpoint visual references](references/APS-1D-2.md).

### Learning readiness and demand evidence

- Keep Basic workflows available from approved inputs and explain that ordinary operations collect evidence automatically. Offer historical imports as an independent option.
- Distinguish evidence collection, available descriptive analysis, qualified forecasting and explicit operational activation. Show the current product or context, observed period, units, source, verified coverage and update state. Include the eligible denominator when stated and disclose limitations and provenance on demand.
- Show true zero, missing, censored, unresolved and unfinished periods distinctly using labels and chart marks. Keep chronological gaps visible. Use the standard operational tokens and Western digits with isolated values in RTL. Represent an undefined measure as unavailable.
- Use compact exception filters and distinguish evidence pending from stale analysis. Future activation review must disclose candidate behavior, approved settings, applicability, uncertainty, approval and fallback. Evidence review progress has no numerical completion or activation implication.

### One Order — One Visible Reference

Use the stable executable production order code wherever users follow work across Planning, Factory Floor, production recording, Production History, Quality, Warehouse, Sales traceability, Downtime, Lean Analysis, Plan vs. Actual, Shift Handover, and Maintenance associations. Search terms and filter choices must resolve to the same operational codes shown in results, tooltips, reports, and exports. Keep complete references readable in English and Arabic RTL and at mobile widths.

Transfers, resumptions, and additional production recordings keep the operational order reference. Independently executable split orders each have their own code. Parent demand, customer orders, recordings, execution runs, and receipts retain their own identities. Show relevant relationships under distinct labels in authorized details. Preserve stored references and audit evidence.

### Search by Any Part — Find by Visible Reference

Users can discover records using any meaningful part of the name, code, or reference they see in the interface. Match literal substrings case-insensitively and ignore surrounding whitespace. Search across the authorized eligible set before paging a remote catalogue. Rank suggestions by exact match, then prefix, then other substring matches, with a stable tie-breaker. Preserve selections when the search text or option page changes. Test middle and suffix matches, cleared input, no matches, and mobile and Arabic RTL behavior.

Discovery suggestions resolve to the stored record identity when selected. Operational commands and permission checks continue to use exact identities. See the [search audit and remaining exceptions](../../UX_POLISH_BACKLOG.md#search-audit).

## Numerical formatting and chronological axes

Identifiers, technical measurements and dates that must read LTR use isolated runs (`bdi` or equivalent) within RTL labels. Text alignment uses start, numbers align end and units remain visibly associated. Use Western digits 0–9 in all quantities, durations, prices, percentages, measurements, dates, times, inputs, identifiers, tables, charts, tooltips and warnings. Use clear local duration words in key values, with `numberingSystem: "latn"` for Intl formats. Compact units may be used on chart ticks where space is constrained. Isolate a whole sign/number/unit or time range with `bdi dir="ltr"` inside Arabic RTL. Keep Arabic prose RTL, preserve underlying precision and show unknown separately from zero. Mixed tables use Inter for numeric spans, Arabic font for names/units; alignment and bidi are separate concerns.

Chronological axes increase left to right in both locales. Arabic layout, labels and controls remain RTL. Use proportional bar widths, purposeful legends and accessible focus and tap detail. Prefer exact values supplied by operational evidence. Display related calculations on demand unless they clarify an essential result.

## Decision support and optimization

For [future decision support and optimization](../product-roadmap.md), apply Visual First and One Order — One Visible Reference together. Show the decision, comparable baseline, main tradeoff and any evidence limitation at a glance. Use progressive disclosure for assumptions, sources and detailed calculations. Distinguish scenarios, estimates and approved or observed results with explicit labels. Reuse operational pages and components and review realistic volumes in English and Arabic RTL on desktop and mobile.
