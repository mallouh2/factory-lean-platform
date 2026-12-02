# Factory Lean — UX Polish Backlog

## Visual UX Audit & Simplification

Future platform-wide milestone after the current planned development phases. Review all existing Factory Lean pages against the [mandatory visual-first policy and acceptance checklist](docs/design/FACTORY_LEAN_DESIGN_SYSTEM.md#mandatory-visual-first-design-policy). The policy applies to work already within scope, including the remaining APS phases.

- Look for excessive text, unnecessary tables or columns, duplicate information, weak hierarchy, and opportunities for meaningful graphical representations.
- Trace routine and difficult operational workflows. Record unnecessary interactions or repeated entry, excessive scrolling, and inconsistent components or terminology.
- Trace one operational production order across departments. Check that searches, filters, rows, details, tooltips, and exports use the same executable reference, with genuinely distinct entities labeled separately.
- Record the affected users and tasks, evidence at realistic data volumes, and expected usability or operational benefit. Prioritize by that benefit and preserve approved rules, functionality, data integrity, permissions, and accounting.
- Present prioritized findings and proposed redesigns for owner acceptance before implementing changes. See the [roadmap milestone](docs/smart-planning-aps-roadmap.md#visual-ux-audit--simplification).

### Visual consistency and numerical formatting

During the platform-wide audit, inventory older color and spacing overrides, Arabic-Indic digits or unisolated numeric text, duplicated KPI/timeline controls, density and nested overflow. Compare them against the [operational component catalog](docs/design/FACTORY_LEAN_DESIGN_SYSTEM.md#operational-component-catalog). The current APS changes apply the standard to the authorized surfaces. Review other pages with realistic data volumes, accessible legends and reduced motion before proposing replacements.

### Search audit

| Surface | Current behavior and follow-up |
| --- | --- |
| Production History and Production Orders | History matches the visible executable code across the authorized order catalogue before paging. The Production Orders queue matches both visible executable codes and its labeled demand references. The queue still searches only orders in the retained snapshot. Extending that queue to full historical scope is separate work. |
| Sales Orders and customers | The current Sales list pages by order and shows customer information. It has no customer or order text search. Adding authorized server-side discovery across Sales pages and deciding which customer fields are appropriate require a separate Sales change. Existing Sales order and customer selection controls stay unchanged. |
| Products and materials | Product names in both languages and product codes support trimmed substring search in the Products catalogue. Warehouse material catalogue filters already support contains matching. Shared material selectors only search the eligible options supplied by their workflow, with at most 40 suggestions shown. Larger catalogue-backed selectors or searches on fields they do not display need separate review. |
| Equipment | Shared equipment selectors match the visible labels within the supplied eligible set. They do not provide a factory-wide equipment search. A search across other machine management and equipment lists needs its own authorized scope and UX review. |
| Purchase requests | Existing reference, item and requester filters search before pagination. Applied text now trims whitespace. Dedicated customer and supplier discovery are separate from Purchase Request reference matching. |
