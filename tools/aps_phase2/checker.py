"""Solver-independent replay of a schedule against the authoritative snapshot."""

from collections import defaultdict
from dataclasses import asdict, dataclass

from .contract import index, pinned, placement_terms


class InvalidSchedule(ValueError):
    pass


def group_demands(demands):
    groups = defaultdict(list)
    for demand in demands.values():
        groups[(demand.shipment is not None, demand.shipment or demand.id)].append(demand)
    return dict(sorted(groups.items()))


def group_policy(items):
    # A complete shipment has one readiness gate. An unknown lead for a dated
    # item precludes deadline assurance for that group.
    dated = [item for item in items if item.delivery_target is not None]
    usable = bool(dated) and all(item.delivery_lead is not None for item in items)
    deadline = min(item.ready_deadline for item in dated) if usable else None
    binding = [item for item in items if item.authorized_delivery is not None]
    protected = min(item.authorized_delivery - item.delivery_lead for item in binding) if usable and binding else None
    return min(item.priority for item in items), deadline, protected, max(item.buffer for item in items)


def objectives(priorities, include_scrap):
    result = []
    for priority in priorities:
        result.extend(f"{metric}:{priority}" for metric in ("missed", "dated_open", "late", "undated_open"))
    result.extend(("customer_open", "replenishment_open", "optional_open", "plan_changes",
                   "start_displacement", "makespan", "setup_ticks"))
    if include_scrap:
        result.append("scrap_quanta")
    return tuple(result)


def scrap_comparable(snapshot):
    profiles = [row.profile for row in snapshot.transitions]
    profiles.extend(row.basic for row in snapshot.capabilities if row.basic)
    profiles.extend(restart.profile for order in snapshot.orders for shape in order.shapes
                    for lot in shape for restart in lot.restarts)
    return all(profile.scrap is not None for profile in profiles)


@dataclass(frozen=True)
class Review:
    score: tuple[tuple[str, int], ...]
    demand: tuple[dict, ...]
    occupancy: tuple[dict, ...]
    excluded: tuple[dict, ...]
    limitations: tuple[str, ...]
    changes: tuple[dict, ...]

    def as_dict(self):
        return asdict(self)


def check(snapshot, runs, *, promised_caps=None, expected_score=None, allow_incomplete=False, _tables=None):
    lines, caps, orders, demands, pools, transitions, lots = _tables or index(snapshot)
    by_order, by_line = defaultdict(list), defaultdict(list)
    seen = set()
    for run in runs:
        if run.lot in seen or run.lot not in lots or run.line not in lines:
            raise InvalidSchedule("Duplicate or unknown run")
        seen.add(run.lot)
        if (any(type(tick) is not int for tick in (run.staging, run.production, run.end))
                or not 0 <= run.staging <= run.production < run.end <= snapshot.horizon):
            raise InvalidSchedule("Run precision or bounds")
        order, _ = lots[run.lot]
        by_order[order.id].append(run)
        by_line[run.line].append(run)

    totals, changes, excluded = defaultdict(int), [], []
    for order in orders.values():
        actual = by_order[order.id]
        selected = {run.lot for run in actual}
        if selected and not any(
            selected == {lot.id for lot in shape}
            or allow_incomplete and selected <= {lot.id for lot in shape}
            for shape in order.shapes
        ):
            raise InvalidSchedule("Run shape or split mismatch")
        if not selected:
            if (order.mandatory or pinned(snapshot, order)) and not allow_incomplete:
                raise InvalidSchedule("Required run missing")
            totals[order.purpose + "_open"] += 1
            possible_lines = {cap.line for cap in caps.values() if cap.product == order.product}
            reason = "no_capability" if not possible_lines else "not_allocated_within_scope"
            if not allow_incomplete and possible_lines and not any(
                placement_terms(order, lot, line, before, caps, transitions)
                for shape in order.shapes for lot in shape for line in possible_lines
                for before in {lines[line].initial, *(job.configuration for job in orders.values())}
            ):
                reason = "eligibility_or_evidence_unavailable"
            excluded.append({"order": order.id, "reason": reason})
        previous = order.original
        unchanged = len(actual) == 1 and previous == (actual[0].line, actual[0].staging, actual[0].end)
        if pinned(snapshot, order) and not unchanged and not (allow_incomplete and not actual):
            raise InvalidSchedule("Protected interval changed")
        if previous and not unchanged:
            displacement = abs(min(run.staging for run in actual) - previous[1]) if actual else 0
            totals["plan_changes"] += 1
            totals["start_displacement"] += displacement
            changes.append({"order": order.id, "previous": previous, "start_displacement": displacement,
                            "candidate": [(run.line, run.staging, run.end) for run in actual]})

    occupancy, limitations = [], set()
    resource_events = {resource.id: defaultdict(int) for resource in snapshot.resources}
    for resource in snapshot.resources:
        for left, right, amount in resource.reservations:
            resource_events[resource.id][left] += amount
            resource_events[resource.id][right] -= amount
    material_events = {key: defaultdict(int) for key in pools}
    for key, pool in pools.items():
        for at, amount in pool.events:
            material_events[key][at] += amount
    alloc = {key: demand.external_quantity for key, demand in demands.items()}
    finish = {key: demand.external_ready or 0 for key, demand in demands.items()}
    for key, actual in sorted(by_line.items()):
        line = lines[key]
        before, last = line.initial, line.release
        for run in sorted(actual, key=lambda row: (row.staging, row.lot)):
            order, lot = lots[run.lot]
            if run.staging < max(order.release, last):
                raise InvalidSchedule("Release, active hold or line overlap")
            if not any(left <= run.staging and run.end <= right for left, right in line.windows):
                raise InvalidSchedule("Run crosses an unverified calendar boundary")
            if any(run.staging < right and left < run.end for left, right in line.holds):
                raise InvalidSchedule("Run overlaps maintenance or reserved work")
            terms = placement_terms(order, lot, key, before, caps, transitions)
            if terms is None:
                raise InvalidSchedule("Ineligible line or missing occupancy/material evidence")
            setup, production, occupied, scrap, staging, sources = terms
            if (run.production, run.end) != (run.staging + setup, run.production + production):
                raise InvalidSchedule("Incorrect directed setup, restart or rate")
            change = transitions.get((key, before, order.configuration))
            basis = change.profile if change else caps[key, order.product].basic
            last, before = run.end, order.configuration
            totals["makespan"] = max(totals["makespan"], last)
            totals["setup_ticks"] += occupied
            if scrap is None:
                limitations.add("scrap_evidence_incomplete")
            else:
                totals["scrap_quanta"] += scrap
            if any(source == "basic" for source, _ in sources):
                limitations.add("basic_planning_fallback")
            nominal = key in lot.basic_nominal_lines and basis.source == "basic" and not basis.includes_restart
            if nominal:
                limitations.add("conditional_future_restart_unknown")
            for pool, amount in staging.items():
                material_events[pool][run.staging] -= amount
            for resource, amount in lot.resources:
                resource_events[resource][run.staging] += amount
                resource_events[resource][run.end] -= amount
            for demand, amount in lot.allocations:
                alloc[demand] += amount
                finish[demand] = max(finish[demand], run.end)
            restart = next((row for row in lot.restarts if row.line == key), None)
            occupancy.append({"order": order.id, "lot": lot.id, "line": key, "from": run.staging,
                              "production": run.production, "end": run.end, "setup_ticks": occupied,
                              "reserved_before_production": setup, "scrap_quanta": scrap, "sources": sources,
                              "physical_context": "covered_by_combined_allowance" if basis.includes_restart
                              else restart.kind if restart else "continuous" if key in lot.continuous_lines
                              else "basic_nominal"})
    for resource in snapshot.resources:
        load = 0
        for tick, change in sorted(resource_events[resource.id].items()):
            load += change
            if load > resource.capacity:
                raise InvalidSchedule(f"Secondary resource conflict in {resource.id} at tick {tick}")
    for key, events in material_events.items():
        balance = pools[key].opening
        for at in sorted(events):
            balance += events[at]
            if balance < 0:
                raise InvalidSchedule(f"Material shortage in {key} at tick {at}")

    demand_review, priorities = [], set()
    for key, items in group_demands(demands).items():
        priority, deadline, _, _ = group_policy(items)
        priorities.add(priority)
        open_quantity = any(alloc[item.id] < item.quantity for item in items)
        ready = None if open_quantity else max(finish[item.id] for item in items)
        real_limits = [item.ready_limit for item in items if item.ready_limit is not None]
        if real_limits and (ready is None or ready > min(real_limits)) and not allow_incomplete:
            raise InvalidSchedule("Authorized hard readiness limit")
        if promised_caps and key in promised_caps and (ready is None or ready > promised_caps[key]):
            raise InvalidSchedule("Protected customer baseline or buffer")
        late = max(0, ready - deadline) if ready is not None and deadline is not None else 0
        if deadline is None and any(item.delivery_target is not None for item in items):
            totals[f"dated_open:{priority}"] += open_quantity
        elif deadline is None:
            totals[f"undated_open:{priority}"] += open_quantity
        else:
            totals[f"dated_open:{priority}"] += open_quantity
            totals[f"missed:{priority}"] += bool(late or open_quantity and deadline <= snapshot.horizon)
            totals[f"late:{priority}"] += late
        for item in items:
            projected = None if ready is None or item.delivery_lead is None else ready + item.delivery_lead
            if item.delivery_lead is None and item.delivery_target is not None:
                limitations.add("delivery_lead_unverified")
            demand_review.append({"id": item.id, "shipment": item.shipment, "allocated": alloc[item.id],
                                  "remaining": item.quantity - alloc[item.id], "requested": item.requested_delivery,
                                  "authorized": item.authorized_delivery, "required_ready": item.ready_deadline,
                                  "production_ready": ready, "estimated_delivery": projected,
                                  "actual_production_completion": None, "actual_warehouse_readiness": None,
                                  "actual_customer_delivery": None,
                                  "readiness_margin": None if ready is None or item.ready_deadline is None
                                  else item.ready_deadline - ready, "configured_buffer": item.buffer,
                                  "delivery_assurance": "estimate_only" if projected is not None else "unverified"})
    include_scrap = scrap_comparable(snapshot)
    if not include_scrap:
        limitations.add("scrap_excluded_from_ranking_due_to_incomplete_comparability")
    score = tuple((name, totals[name]) for name in objectives(sorted(priorities), include_scrap))
    if expected_score is not None and dict(score) != dict(expected_score):
        raise InvalidSchedule("Reported objective values differ from checked schedule")
    return Review(score, tuple(demand_review), tuple(occupancy), tuple(excluded), tuple(sorted(limitations)),
                  tuple(changes))
