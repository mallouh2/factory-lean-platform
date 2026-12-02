"""Conventional priority dispatch using earliest checked insertion."""

from itertools import pairwise
from time import monotonic

from .checker import InvalidSchedule, check
from .contract import Run, index, pinned, placement_terms


def dispatch(snapshot, deadline=None):
    tables = index(snapshot)
    lines, caps, orders, demands, pools, transitions, lots = tables
    runs = ()
    # A stock receipt is the earliest other useful start after a material failure.
    receipt_ticks = {tick for pool in pools.values() for tick, amount in pool.events if amount > 0}

    def insert(current, order, lot):
        original = order.original if pinned(snapshot, order) else None
        choices = []
        for line in sorted(lines.values(), key=lambda item: item.id):
            if original and original[0] != line.id:
                continue
            local = sorted((run for run in current if run.line == line.id), key=lambda run: run.staging)
            others = tuple(run for run in current if run.line != line.id)
            for gap, (prior, following) in enumerate(pairwise([None, *local, None])):
                before = lots[prior.lot][0].configuration if prior else line.initial
                terms = placement_terms(order, lot, line.id, before, caps, transitions)
                if terms is None:
                    continue
                setup, duration, *_ = terms
                left = max(line.release, order.release, prior.end if prior else 0)
                right = following.staging if following else snapshot.horizon
                boundaries = {left, *receipt_ticks, *(a for a, _ in line.windows), *(b for _, b in line.holds)}
                if original:
                    boundaries = {original[1]}
                for start in sorted(boundaries):
                    if deadline is not None and monotonic() >= deadline:
                        return None
                    end = start + setup + duration
                    if not left <= start < end <= right or (original and end != original[2]):
                        continue
                    added = Run(lot.id, line.id, start, start + setup, end)
                    # Keep already dispatched placements fixed. A new predecessor
                    # is admissible only if their frozen timing still checks.
                    proposal = others + tuple(local[:gap]) + (added,) + tuple(local[gap:])
                    try:
                        check(snapshot, proposal, allow_incomplete=True, _tables=tables)
                    except InvalidSchedule:
                        continue
                    choices.append((end, start, line.id, proposal))
                    break
        return min(choices, key=lambda row: row[:3])[3] if choices else None

    def rank(order):
        demand_ids = {key for lot in order.shapes[0] for key, _ in lot.allocations}
        deadlines = [demands[key].delivery_target for key in demand_ids if demands[key].delivery_target is not None]
        priority = min((demands[key].priority for key in demand_ids), default=order.priority)
        return (not pinned(snapshot, order), ("customer", "replenishment", "optional").index(order.purpose),
                priority, not deadlines, min(deadlines, default=0), -order.age, order.id)

    for order in sorted(orders.values(), key=rank):
        if deadline is not None and monotonic() >= deadline:
            break
        choices = []
        for number, shape in enumerate(order.shapes):
            trial = runs
            for lot in shape:
                trial = insert(trial, order, lot)
                if trial is None:
                    break
            if trial is not None:
                new = [run for run in trial if run.lot in {lot.id for lot in shape}]
                choices.append((max(run.end for run in new), number, trial))
        if choices:
            runs = min(choices, key=lambda row: row[:2])[2]
    try:
        return runs, check(snapshot, runs, _tables=tables)
    except InvalidSchedule:
        return None, None
