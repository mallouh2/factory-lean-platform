# Factory Lean Design System

## Approved interface policies

### Mandatory Visual-First Design Policy

**Visual First, Text Minimal — Simple by Default, Detailed on Demand.** Owner-established on 26 November 2026. This policy applies to every new or modified Factory Lean screen, component, report, and workflow, including the remaining APS phases. It takes effect independently of V1 visual direction and token approval. Follow the existing [UX Simplicity Standard](UX_SIMPLICITY_STANDARD.md) for operational patterns.

- Make the current situation, its operational consequence, and the next permitted action understandable at a glance. Use short, precise labels. Remove repeated wording and duplicate information.
- Use compact charts, progress bars, timelines, status indicators, diagrams, or icons where they improve comprehension, operational efficiency, or decision quality. Use consistent meanings for status, series, and interactions across the platform. Use readable text, symbols, or patterns alongside color for important information. Avoid decorative graphics and representations that exaggerate, distort, or conceal the underlying data.
- Keep essential warnings, blockers, approvals, and exact quantities with their units visible at the point of decision. Preserve access to source evidence, history, and explanations. Put secondary detail behind a clearly labeled disclosure. Use a table when precise comparison or review is easier that way.
- Keep the number of cards, charts, icons, colors, and nested scroll areas low. Use purposeful spacing and a clear reading order. Reduce unnecessary interactions and repeated manual entry by reusing verified context. Retain actions and confirmations required for operational safety.
- Preserve accessible names, keyboard and touch access, readable contrast, accurate units and scales, and honest treatment of missing or uncertain data. Keep approved business rules, permissions, accounting, and functionality intact.

#### Visual-first design acceptance checklist

- Can users understand the current situation within a few seconds and recognize the required or next permitted action immediately?
- Would a visual explain anything more clearly than the current text, while preserving exact values, units, and warnings?
- Can users request secondary details when needed and still reach the evidence required for their task?
- Can they complete the same task with fewer interactions or less repeated entry while retaining required safeguards?
- Are layout, density, and scrolling practical with realistic data volumes?
- Does the result work in English and Arabic RTL on desktop and mobile, including keyboard and touch use?

### One Order — One Visible Reference

Use the stable executable production order code wherever users follow work across Planning, Factory Floor, production recording, Production History, Quality, Warehouse, Sales traceability, Downtime, Lean Analysis, Plan vs. Actual, Shift Handover, and Maintenance associations. Search terms and filter choices must resolve to the same operational codes shown in results, tooltips, reports, and exports. Keep complete references readable in English and Arabic RTL and at mobile widths.

Transfers, resumptions, and additional production recordings keep the operational order reference. Independently executable split orders each have their own code. Parent demand, customer orders, recordings, execution runs, and receipts retain their own identities. Show relevant relationships under distinct labels in authorized details. Preserve stored references and audit evidence.

### Search by Any Part — Find by Visible Reference

Users can discover records using any meaningful part of the name, code, or reference they see in the interface. Match literal substrings case-insensitively and ignore surrounding whitespace. Search across the authorized eligible set before paging a remote catalogue. Rank suggestions by exact match, then prefix, then other substring matches, with a stable tie-breaker. Preserve selections when the search text or option page changes. Test middle and suffix matches, cleared input, no matches, and mobile and Arabic RTL behavior.

Discovery suggestions resolve to the stored record identity when selected. Operational commands and permission checks continue to use exact identities. See the [search audit and remaining exceptions](../../UX_POLISH_BACKLOG.md#search-audit).

## Decision support and optimization

For [future decision support and optimization](../product-roadmap.md), apply Visual First and One Order — One Visible Reference together. Show the decision, comparable baseline, main tradeoff and any evidence limitation at a glance. Use progressive disclosure for assumptions, sources and detailed calculations. Distinguish scenarios, estimates and approved or observed results with explicit labels. Reuse operational pages and components and review realistic volumes in English and Arabic RTL on desktop and mobile.
