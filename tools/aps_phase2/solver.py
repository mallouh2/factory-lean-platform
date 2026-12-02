"""Bounded CP-SAT scheduling from immutable, offline snapshots."""

from collections import defaultdict
from dataclasses import asdict, dataclass, replace
from math import isfinite
from time import monotonic

import ortools
from ortools.sat.python import cp_model

from .baseline import dispatch
from .checker import InvalidSchedule, check, group_demands, group_policy, objectives, scrap_comparable
from .contract import LIMIT, Run, index, pinned, placement_terms


@dataclass(frozen=True)
class Settings:
    seconds: float = 5
    seed: int = 17
    warm_start: bool = True
    arc_limit: int = 100_000
    alternative: bool = False
    baseline_seconds: float = 1.5


@dataclass(frozen=True)
class Node:
    present: object
    start: object
    production: object
    end: object


def start_ranges(line, release, length):
    ranges = []
    for begin, end in line.windows:
        left = max(release, line.release, begin)
        for blocked, resumes in sorted(line.holds):
            if resumes <= left or blocked >= end:
                continue
            if left + length <= blocked:
                ranges.append((left, blocked - length))
            left = resumes
        if left + length <= end:
            ranges.append((left, end - length))
    return ranges


def baseline_caps(groups, review):
    if review is None:
        return {}
    readiness = {row["id"]: row["production_ready"] for row in review.demand}
    caps = {}
    for key, items in groups.items():
        _, deadline, binding, buffer = group_policy(items)
        old = readiness[items[0].id]
        if binding is not None and old is not None:
            caps[key] = max(old, binding - buffer)
        elif deadline is not None and buffer and old is not None:
            caps[key] = max(old, deadline - buffer)
    return caps


def build(snapshot, promise_caps, arc_limit):
    lines, caps, orders, demands, pools, transitions, lots = index(snapshot)
    horizon = snapshot.horizon
    model = cp_model.CpModel()
    nodes, choices, modes, edges = {}, {}, {}, {}
    stats = defaultdict(int)
    cost = defaultdict(list)
    contributions, times, material = defaultdict(list), defaultdict(list), defaultdict(list)
    checked_scrap = scrap_comparable(snapshot)
    secondary = defaultdict(list)

    for lot_id, (_, lot) in sorted(lots.items()):
        nodes[lot_id] = Node(model.new_bool_var(f"selected_{lot_id}"),
                             *(model.new_int_var(0, horizon, f"{field}_{lot_id}")
                               for field in ("start", "production", "end")))
        node = nodes[lot_id]
        for field in (node.start, node.production, node.end):
            model.add(field == 0).only_enforce_if(node.present.Not())
        for key, amount in lot.allocations:
            contributions[key].append(amount * node.present)
            times[key].append(node.end)

    for order in sorted(orders.values(), key=lambda row: row.id):
        shape_flags = [model.new_bool_var(f"shape_{order.id}_{n}") for n in range(len(order.shapes))]
        planned = model.new_bool_var(f"planned_{order.id}")
        model.add(sum(shape_flags) == planned)
        if order.mandatory or pinned(snapshot, order):
            model.add(planned == 1)
        for shape, flag in zip(order.shapes, shape_flags):
            for lot in shape:
                model.add(nodes[lot.id].present == flag)
        cost[order.purpose + "_open"].append(1 - planned)
        if order.original:
            old_line, old_start, old_end = order.original
            stable = []
            starts = []
            for shape in order.shapes:
                for lot in shape:
                    node = nodes[lot.id]
                    active_start = model.new_int_var(0, horizon, f"comparison_start_{lot.id}")
                    model.add(active_start == node.start).only_enforce_if(node.present)
                    model.add(active_start == horizon).only_enforce_if(node.present.Not())
                    starts.append(active_start)
                    if len(shape) == 1:
                        stable.append((lot.id, old_line, old_start, old_end))
            earliest = model.new_int_var(0, horizon, f"earliest_{order.id}")
            model.add_min_equality(earliest, starts)
            raw = model.new_int_var(0, horizon, f"raw_displacement_{order.id}")
            model.add_abs_equality(raw, earliest - old_start)
            displacement = model.new_int_var(0, horizon, f"displacement_{order.id}")
            model.add(displacement == raw).only_enforce_if(planned)
            model.add(displacement == 0).only_enforce_if(planned.Not())
            cost["start_displacement"].append(displacement)
            choices[order.id] = stable

    line_presence = defaultdict(list)
    unchanged = defaultdict(list)
    for line in sorted(lines.values(), key=lambda row: row.id):
        possible = {}
        configurations = {line.initial, *(order.configuration for order in orders.values()
                                           if (line.id, order.product) in caps)}
        for lot_id, (order, lot) in sorted(lots.items()):
            if pinned(snapshot, order) and order.original[0] != line.id:
                continue
            if pinned(snapshot, order) and not any(len(shape) == 1 and shape[0] == lot for shape in order.shapes):
                continue
            for before in sorted(configurations):
                terms = placement_terms(order, lot, line.id, before, caps, transitions)
                if terms is None:
                    continue
                setup, production, union, scrap, staging, _ = terms
                length = setup + production
                ranges = start_ranges(line, order.release, length)
                if pinned(snapshot, order):
                    _, fixed, end = order.original
                    ranges = [(fixed, fixed)] if fixed + length == end and any(a <= fixed <= b for a, b in ranges) else []
                if ranges:
                    possible.setdefault(lot_id, {})[before] = (terms, ranges)
        if not possible:
            continue
        positions = list(possible)
        line_used = model.new_bool_var(f"line_used_{line.id}")
        arcs = [(0, 0, line_used.Not())]
        presence = {lot: model.new_bool_var(f"{lot}_on_{line.id}") for lot in positions}
        model.add(sum(presence.values()) > 0).only_enforce_if(line_used)
        model.add(sum(presence.values()) == 0).only_enforce_if(line_used.Not())
        incoming = defaultdict(list)
        intervals = []
        earliest_end = {lot: min(left + terms[0] + terms[1] for terms, ranges in possible[lot].values()
                                 for left, _ in ranges) for lot in positions}
        for i, lot in enumerate(positions, 1):
            arcs.append((i, i, presence[lot].Not()))
            arcs.append((i, 0, model.new_bool_var(f"last_{line.id}_{i}")))
            if line.initial in possible[lot]:
                first = model.new_bool_var(f"first_{line.id}_{i}")
                edges[line.id,None,lot]=first
                arcs.append((0, i, first))
                incoming[lot, line.initial].append(first)
            for j, pred in enumerate(positions, 1):
                family = lots[pred][0].configuration
                if pred == lot:
                    continue
                if lots[pred][0].id == lots[lot][0].id and not any(
                    {pred, lot} <= {member.id for member in shape} for shape in lots[lot][0].shapes
                ):
                    stats["arcs_pruned_by_shape"] = stats.get("arcs_pruned_by_shape", 0) + 1
                    continue
                if family not in possible[lot]:
                    continue
                if earliest_end[pred] > max(right for _, right in possible[lot][family][1]):
                    stats["arcs_pruned_by_time"] += 1
                    continue
                edge = model.new_bool_var(f"edge_{line.id}_{j}_{i}")
                edges[line.id,pred,lot]=edge
                arcs.append((j, i, edge))
                incoming[lot, family].append(edge)
                model.add(nodes[pred].end <= nodes[lot].start).only_enforce_if(edge)
                stats["directed_arcs"] += 1
                if stats["directed_arcs"] > arc_limit:
                    raise RuntimeError("Directed arc limit reached")
            node = nodes[lot]
            line_presence[lot].append(presence[lot])
            for before, (terms, ranges) in possible[lot].items():
                setup, production, union, scrap, staging, _ = terms
                flag = model.new_bool_var(f"mode_{line.id}_{lot}_{before}")
                modes[lot, line.id, before] = flag
                model.add(flag == sum(incoming[lot, before]))
                model.add_linear_expression_in_domain(node.start, cp_model.Domain.from_intervals(ranges)).only_enforce_if(flag)
                model.add(node.production == node.start + setup).only_enforce_if(flag)
                block = model.new_optional_interval_var(node.start, setup + production, node.end,
                                                        flag, f"block_{line.id}_{lot}_{before}")
                intervals.append(block)
                for resource, amount in lots[lot][1].resources:
                    secondary[resource].append((block, amount))
                cost["setup_ticks"].append(union * flag)
                if checked_scrap:
                    cost["scrap_quanta"].append(scrap * flag)
                for pool, amount in staging.items():
                    if amount:
                        material[pool, lot, amount].append(flag)
                stats["modes"] += 1
            model.add(presence[lot] == sum(modes[lot, line.id, before] for before in possible[lot]))
            order, _ = lots[lot]
            for old_lot, old_line, old_start, old_end in choices.get(order.id, ()):
                if old_lot != lot or old_line != line.id:
                    continue
                equal_times = []
                for variable, tick in ((node.start, old_start), (node.end, old_end)):
                    equals = model.new_bool_var(f"same_{variable.name}")
                    model.add(variable == tick).only_enforce_if(equals)
                    model.add(variable != tick).only_enforce_if(equals.Not())
                    equal_times.append(equals)
                stable = model.new_bool_var(f"unchanged_{lot}")
                args = [presence[lot], *equal_times]
                model.add_bool_and(args).only_enforce_if(stable)
                model.add_bool_or([arg.Not() for arg in args]).only_enforce_if(stable.Not())
                unchanged[order.id].append(stable)
        model.add_circuit(arcs)
        model.add_no_overlap(intervals)
    for lot, node in nodes.items():
        model.add(node.present == sum(line_presence[lot]))
    for resource in snapshot.resources:
        for left, right, quantity in resource.reservations:
            hold = model.new_fixed_size_interval_var(left, right - left, f"hold_{resource.id}_{left}_{right}")
            secondary[resource.id].append((hold, quantity))
        if secondary[resource.id]:
            intervals, quantities = zip(*secondary[resource.id])
            model.add_cumulative(intervals, quantities, resource.capacity)
    for order in orders.values():
        if order.original:
            cost["plan_changes"].append(1 - sum(unchanged[order.id]))
    withdrawals = defaultdict(list)
    for (pool, lot, amount), flags in material.items():
        charged = model.new_bool_var(f"charge_{pool}_{lot}_{amount}")
        model.add(charged == sum(flags))
        withdrawals[pool].append((lot, amount, charged))
    for key, supply in pools.items():
        events = defaultdict(int)
        for tick, amount in supply.events:
            events[tick] += amount
        breakpoints = sorted({0, horizon + 1, *events})
        available = supply.opening
        # Within each constant-supply segment, cumulative withdrawal can
        # only increase. Its last integer tick is the strongest constraint.
        for left, next_tick in zip(breakpoints, breakpoints[1:]):
            available += events[left]
            terms = []
            for lot, amount, charged in withdrawals[key]:
                cutoff = next_tick - 1
                if cutoff == horizon:
                    earlier_charge = charged
                else:
                    early = model.new_bool_var(f"staged_by_{key}_{lot}_{amount}_{cutoff}")
                    model.add(nodes[lot].start <= cutoff).only_enforce_if(early)
                    model.add(nodes[lot].start > cutoff).only_enforce_if(early.Not())
                    earlier_charge = model.new_bool_var(f"charge_by_{key}_{lot}_{amount}_{cutoff}")
                    model.add_bool_and([early, charged]).only_enforce_if(earlier_charge)
                    model.add_bool_or([early.Not(), charged.Not()]).only_enforce_if(earlier_charge.Not())
                terms.append(amount * earlier_charge)
            if sum(amount for _, amount, _ in withdrawals[key]) >= LIMIT:
                raise ValueError("Unsafe material expression")
            model.add(sum(terms) <= available)
            stats["material_prefixes"] += 1

    groups = group_demands(demands)
    priorities = set()
    for key, items in groups.items():
        priority, deadline, _, _ = group_policy(items)
        priorities.add(priority)
        full, group_times = [], []
        for item in items:
            complete = model.new_bool_var(f"complete_{item.id}")
            quantity = item.external_quantity + sum(contributions[item.id])
            model.add(quantity == item.quantity).only_enforce_if(complete)
            model.add(quantity < item.quantity).only_enforce_if(complete.Not())
            full.append(complete)
            group_times.extend([item.external_ready or 0, *times[item.id]])
        ceiling = max(horizon, *(item.external_ready or 0 for item in items))
        complete_group = model.new_bool_var(f"ready_{key}")
        model.add_bool_and(full).only_enforce_if(complete_group)
        model.add_bool_or([item.Not() for item in full]).only_enforce_if(complete_group.Not())
        finish = model.new_int_var(0, ceiling, f"finish_{key}")
        model.add_max_equality(finish, group_times)
        limits = [item.ready_limit for item in items if item.ready_limit is not None]
        if key in promise_caps:
            limits.append(promise_caps[key])
        if limits:
            model.add(complete_group == 1)
            model.add(finish <= min(limits))
        if deadline is None:
            rank = "dated_open" if any(item.delivery_target is not None for item in items) else "undated_open"
            cost[f"{rank}:{priority}"].append(1 - complete_group)
            continue
        upper = max(0, ceiling - deadline)
        if upper * max(1, len(groups)) >= LIMIT:
            raise ValueError("Unsafe tardiness expression")
        raw = model.new_int_var(0, upper, f"raw_late_{key}")
        model.add_max_equality(raw, [0, finish - deadline])
        late = model.new_int_var(0, upper, f"late_{key}")
        model.add(late == raw).only_enforce_if(complete_group)
        model.add(late == 0).only_enforce_if(complete_group.Not())
        missed = model.new_bool_var(f"missed_{key}")
        model.add(late > 0).only_enforce_if([missed, complete_group])
        model.add(late == 0).only_enforce_if([missed.Not(), complete_group])
        model.add(missed == int(deadline <= horizon)).only_enforce_if(complete_group.Not())
        cost[f"missed:{priority}"].append(missed)
        cost[f"dated_open:{priority}"].append(1 - complete_group)
        cost[f"late:{priority}"].append(late)
    end = model.new_int_var(0, horizon, "makespan")
    model.add_max_equality(end, [0, *(node.end for node in nodes.values())])
    cost["makespan"].append(end)
    scores = {key: sum(cost[key]) for key in objectives(sorted(priorities), checked_scrap)}
    return model, nodes, modes, edges, scores, dict(stats)


def result_schedule(schedules, review):
    return None if review is None else {"runs": [asdict(run) for run in schedules], **review.as_dict()}


def impact(base, candidate):
    before = dict(base["score"])
    after = dict(candidate["score"])
    source = {row["id"]: row for row in base["demand"]}
    return {
        "score_delta": {name: after[name] - before[name] for name in after if after[name] != before[name]},
        "delivery_impact": [
            {"id": row["id"], "before": source[row["id"]]["estimated_delivery"], "after": row["estimated_delivery"],
             "authorized": row["authorized"]}
            for row in candidate["demand"] if row["estimated_delivery"] != source[row["id"]]["estimated_delivery"]
        ],
        "buffer_review": [
            {"id": row["id"], "baseline_margin": source[row["id"]]["readiness_margin"],
             "candidate_margin": row["readiness_margin"], "configured_buffer": row["configured_buffer"],
             "approval_required": "case_by_case_planner_review"}
            for row in candidate["demand"]
            if row["readiness_margin"] is not None and source[row["id"]]["readiness_margin"] is not None
            and row["readiness_margin"] < min(row["configured_buffer"], source[row["id"]]["readiness_margin"])
        ],
        "schedule_changes": candidate["changes"],
        "approval_required": "authorized_planner_review_of_affected_orders",
    }


def solve(snapshot, settings=Settings()):
    if (not isfinite(settings.seconds) or settings.seconds <= 0 or settings.arc_limit <= 0
            or not isfinite(settings.baseline_seconds) or settings.baseline_seconds <= 0):
        raise ValueError("Expected a positive pilot time and arc limit")
    began = monotonic()
    refs, conventional = dispatch(snapshot, began + settings.baseline_seconds)
    started_cp = monotonic()
    groups = group_demands({row.id: row for row in snapshot.demands})
    promise_caps = baseline_caps(groups, conventional)
    baseline = result_schedule(refs, conventional)
    timing={"model_build":0.0,"solver_search":0.0,"checker":0.0}
    result = {"version": "aps2-offline-v1", "snapshot": snapshot.fingerprint, "tick_seconds": snapshot.tick_seconds,
              "quantity_quantum": snapshot.quantity_quantum, "mass_quantum_kg": snapshot.mass_quantum_kg,
              "baseline": baseline, "optimized": None, "recommendation": None, "status": None, "stages": [],
              "engine": f"OR-Tools {ortools.__version__}", "settings": asdict(settings), "stats": {}}

    def finish(status, reason=None):
        result["status"] = status
        result["reason"] = reason
        candidate = result["optimized"]
        if candidate and (not baseline or dict(candidate["score"]) != dict(baseline["score"])):
            result["recommendation"] = "optimized"
        elif baseline:
            result["recommendation"] = "checked_dispatch"
        result["elapsed_seconds"] = monotonic() - began
        result["baseline_seconds"] = started_cp - began
        result["search_seconds"] = monotonic() - started_cp
        result["timing_seconds"] = timing
        result["impact"] = impact(baseline, candidate) if baseline and candidate else None
        return result

    try:
        model, nodes, modes, edges, scores, stats = build(snapshot, promise_caps, settings.arc_limit)
        result["stats"] = stats
        if error := model.validate():
            return finish("invalid_model", error)
        timing["model_build"]=monotonic()-started_cp
        if settings.alternative:
            stable = ("plan_changes", "start_displacement")
            ordered = [name for name in scores if name not in stable] + list(stable)
        else:
            ordered = list(scores)
        solver = cp_model.CpSolver()
        solver.parameters.num_search_workers = 1
        solver.parameters.random_seed = settings.seed
        solver.parameters.absolute_gap_limit = 0
        solver.parameters.relative_gap_limit = 0
        if refs is not None and settings.warm_start:
            hint = {run.lot: run for run in refs}
            for lot, node in nodes.items():
                run = hint.get(lot)
                model.add_hint(node.present, int(run is not None))
                if run:
                    model.add_hint(node.start, run.staging)
                    model.add_hint(node.production, run.production)
                    model.add_hint(node.end, run.end)
            order_by_lot={lot.id:order for order in snapshot.orders for shape in order.shapes for lot in shape}
            hinted_edges=set()
            hinted_modes=set()
            for line in snapshot.lines:
                previous,configuration=None,line.initial
                for run in sorted((a for a in refs if a.line==line.id),key=lambda a:a.staging):
                    hinted_edges.add((line.id,previous,run.lot))
                    hinted_modes.add((run.lot,line.id,configuration))
                    previous,configuration=run.lot,order_by_lot[run.lot].configuration
            for key,edge in edges.items():
                model.add_hint(edge,int(key in hinted_edges))
            for key,mode in modes.items():
                model.add_hint(mode,int(key in hinted_modes))
        checked_score=dict(conventional.score) if conventional else None
        for name in ordered:
            expression = scores[name]
            if type(expression) is int:
                continue
            # Every tier is a sum of nonnegative counts, durations or mass.
            # A checked feasible incumbent at zero proves this tier immediately.
            if checked_score is not None and checked_score[name]==0:
                model.add(expression==0)
                result["stages"].append({"name":name,"incumbent":0,"bound":0,"relative_gap":0,
                                         "proven":True,"proof":"nonnegative_lower_bound"})
                continue
            remaining = settings.seconds - (monotonic() - started_cp)
            if remaining <= 0:
                return finish("feasible" if result["optimized"] else "timeout", "time_budget")
            model.minimize(expression)
            solver.parameters.max_time_in_seconds = remaining
            status = solver.solve(model)
            timing["solver_search"]+=solver.wall_time
            if status == cp_model.INFEASIBLE:
                if result["optimized"] is not None or baseline is not None:
                    result["optimized"] = None
                    return finish("invalid_model", "infeasibility_conflicts_with_checked_incumbent")
                return finish("infeasible")
            if status == cp_model.MODEL_INVALID:
                return finish("invalid_model")
            if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                return finish("feasible" if result["optimized"] else "timeout", "search_limit")
            runs = tuple(sorted((Run(lot, line, solver.value(nodes[lot].start),
                                     solver.value(nodes[lot].production), solver.value(nodes[lot].end))
                                 for (lot, line, _), flag in modes.items() if solver.boolean_value(flag)),
                                key=lambda run: (run.line, run.staging, run.lot)))
            verifying=monotonic()
            report = check(snapshot, runs, promised_caps=promise_caps,
                           expected_score=[(key, solver.value(value)) for key, value in scores.items()])
            timing["checker"]+=monotonic()-verifying
            incumbent, bound = solver.value(expression), solver.best_objective_bound
            result["stages"].append({"name": name, "incumbent": incumbent, "bound": bound,
                                     "relative_gap": max(0, incumbent - bound) / max(1, abs(incumbent)),
                                     "proven": status == cp_model.OPTIMAL})
            if baseline and tuple(dict(report.score)[key] for key in ordered) > tuple(dict(conventional.score)[key] for key in ordered):
                return finish("feasible", "checked_dispatch_scores_better")
            result["optimized"] = result_schedule(runs, report)
            checked_score=dict(report.score)
            if status != cp_model.OPTIMAL:
                return finish("feasible", "unproven_objective")
            model.add(expression == incumbent)
            if settings.warm_start:
                model.clear_hints()
                for node in nodes.values():
                    for variable in (node.present, node.start, node.production, node.end):
                        model.add_hint(variable, solver.value(variable))
        return finish("optimal")
    except InvalidSchedule as error:
        result["optimized"] = None
        return finish("checker_rejected", str(error))
    except (ValueError, RuntimeError, OverflowError) as error:
        return finish("execution_failure", str(error))


def advisory_alternative(snapshot, primary, settings=Settings()):
    """Offer a changed schedule only after checking the same service outcomes."""
    if primary["snapshot"] != snapshot.fingerprint or not primary["recommendation"]:
        raise ValueError("Primary recommendation does not match the snapshot")
    candidate = primary["baseline" if primary["recommendation"] == "checked_dispatch" else "optimized"]
    # Reconstruct the evidence as well as checking the stored objective.
    runs = tuple(Run(**row) for row in candidate["runs"])
    before = result_schedule(runs, check(snapshot, runs, expected_score=candidate["score"]))
    alternative = solve(snapshot, replace(settings, alternative=True))
    after = alternative["optimized"]
    if after is None:
        return None
    old, new = dict(before["score"]), dict(after["score"])
    service = [name for name in old if name not in (
        "plan_changes", "start_displacement", "makespan", "setup_ticks", "scrap_quanta"
    )]
    if any(old[name] != new[name] for name in service):
        return None
    after_by_id = {row["id"]: row for row in after["demand"]}
    for previous in before["demand"]:
        current = after_by_id[previous["id"]]
        target, due = previous["authorized"], previous["required_ready"]
        former, planned = previous["production_ready"], current["production_ready"]
        if target is not None and due is not None and former is not None:
            # Preserve achieved commitment performance and report any apparent
            # buffer impact as an approval condition, never as an automatic change.
            if planned is None or planned > max(due, former):
                return None
    if not any(new[name] < old[name] for name in ("makespan", "setup_ticks", "scrap_quanta") if name in old):
        return None
    return {"snapshot": snapshot.fingerprint, "status": alternative["status"], "schedule": after,
            **impact(before, after)}
