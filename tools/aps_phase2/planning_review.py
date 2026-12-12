"""Read-only, bounded Planning review fixtures using the Phase 2 checker."""

import json
from dataclasses import replace
from decimal import Decimal
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.aps_phase2.baseline import dispatch
from tools.aps_phase2.checker import check
from tools.aps_phase2.contract import Capability, Demand, Line, Lot, Order, Profile, Restart, Run, Snapshot, Transition
from tools.aps_phase2.fixtures import reference


def review(snapshot, runs, checked):
    score = dict(checked.score)
    scrap = score.get("scrap_quanta")
    return dict(
        duration=score["makespan"] * snapshot.tick_seconds // 60,
        setup=score["setup_ticks"] * snapshot.tick_seconds // 60,
        changes=sum(row["setup_ticks"] > 0 and row["physical_context"] != "startup" for row in checked.occupancy),
        scrapKg=None if scrap is None or snapshot.mass_quantum_kg is None else
        format(scrap * Decimal(snapshot.mass_quantum_kg), "f"),
        onTime=sum(row["estimated_delivery"] is not None and row["estimated_delivery"] <= row["authorized"]
                   for row in checked.demand),
        quantities=[(row["id"], row["allocated"], row["remaining"]) for row in checked.demand],
        bars=[dict(id=r.lot, line=r.line, fromMinute=r.staging * snapshot.tick_seconds // 60,
                   toMinute=r.end * snapshot.tick_seconds // 60) for r in runs],
    )


def sequencing():
    snapshot = reference()
    base, checked = dispatch(snapshot)
    # Existing R12-style bounded alternative, independently checked on the same snapshot.
    trial = (Run("A", "L1", 0, 0, 4), Run("B", "L2", 0, 0, 10), Run("C", "L1", 4, 4, 7))
    return snapshot, base, checked, snapshot, trial, check(snapshot, trial), "transition"


def combined():
    startup = Restart("L1", Profile("manual", "controlled-startup",
                      blocking=((0, 2),), scrap=(("startup", 5),)), kind="startup")
    zero = Profile("verified", "controlled-unchanged-configuration", scrap=())
    # These two physical starts are independently required by a protected stop
    # in the conventional placement. A single earlier run needs just one start.
    a = Order("A", "P", "P", 20, ((Lot("A", 20, (("D1", 20),), restarts=(startup,)),),),
              mandatory=True, release=0)
    b = Order("B", "P", "P", 20, ((Lot("B", 20, (("D2", 20),), restarts=(startup,)),),),
              mandatory=True)
    parent = Order("AB", "P", "P", 40, ((Lot("AB", 40, (("D1", 20), ("D2", 20)),
                                               restarts=(startup,)),),), mandatory=True)
    common = Snapshot("combined-v1", 24, 60, (Line("L1", "P", ((0, 24),), ((10, 12),)),),
                      (Capability("L1", "P", 5),), (a, b),
                      (Demand("D1", 20, authorized_delivery=20, delivery_lead=0, product="P"),
                       Demand("D2", 20, authorized_delivery=20, delivery_lead=0, product="P")),
                      transitions=(Transition("L1", "P", "P", zero),), mass_quantum_kg="0.1")
    # The existing dispatcher finds the conventional two-order placement.
    base, checked = dispatch(common)
    together = replace(common, orders=(parent,))
    trial, trial_checked = dispatch(together)
    if checked is None or trial_checked is None:
        raise ValueError("Controlled schedules did not pass independent replay")
    return common, base, checked, together, trial, trial_checked, "startup"


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("sequence", "combine"):
        raise SystemExit(2)
    a, first, first_checked, b, second, second_checked, scrap_kind = (
        sequencing() if sys.argv[1] == "sequence" else combined())
    before, after = review(a, first, first_checked), review(b, second, second_checked)
    if before["quantities"] != after["quantities"] or before["onTime"] > after["onTime"]:
        raise ValueError("Controlled comparison changed coverage or reduced service")
    print(json.dumps(dict(reference=before, alternative=after, scrapKind=scrap_kind, checked=True),
                     allow_nan=False, separators=(",", ":")))
