"""One bounded request from the canonical Planning adapter, via stdin/stdout."""

import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.aps_phase2.checker import check
from tools.aps_phase2.contract import (Capability, Demand, Line, Lot, Material, Order,
                                       Profile, Resource, Restart, Run, Snapshot, Transition)
from tools.aps_phase2.solver import Settings, solve


def parse_profile(raw):
    if raw is None:
        return None
    return Profile(**{**raw, **{key: None if raw.get(key) is None else tuple(map(tuple, raw[key]))
                                for key in ("scrap", "material") if key in raw},
                      "blocking": tuple(map(tuple, raw.get("blocking", ())))})


def from_snapshot(raw):
    lines = tuple(Line(**{**row, **{key: tuple(map(tuple, row[key])) for key in ("windows", "holds")}})
                  for row in raw["lines"])
    capabilities = []
    for row in raw["capabilities"]:
        capabilities.append(Capability(**{**row, "basic": parse_profile(row.get("basic"))}))
    orders = []
    for row in raw["orders"]:
        shapes = tuple(tuple(Lot(**{**lot,
                                    **{key: tuple(map(tuple, lot.get(key, ())))
                                       for key in ("allocations", "staging", "resources")},
                                    **{key: tuple(lot.get(key, ())) for key in (
                                        "allowed_lines", "continuous_lines", "economic_overrides",
                                        "unverified_restart_lines", "basic_nominal_lines")},
                                    "restarts": tuple(Restart(**{**event, "profile": parse_profile(event["profile"])})
                                                      for event in lot.get("restarts", ()))})
                             for lot in shape) for shape in row["shapes"])
        orders.append(Order(**{**row, "shapes": shapes,
                               "original": tuple(row["original"]) if row.get("original") else None}))
    if not 1 <= len(orders) <= 8 or not 1 <= len(lines) <= 3 or not 1 <= raw["horizon"] <= 10080:
        raise ValueError("Outside the canonical shadow envelope")
    return Snapshot(**{**raw, "lines": lines, "capabilities": tuple(capabilities), "orders": tuple(orders),
                       "demands": tuple(Demand(**row) for row in raw["demands"]),
                       "materials": tuple(Material(**{**row, "events": tuple(map(tuple, row.get("events", ())))})
                                          for row in raw["materials"]),
                       "transitions": tuple(Transition(**{**row, "profile": parse_profile(row["profile"])})
                                            for row in raw.get("transitions", ())),
                       "resources": tuple(Resource(**{**row, "reservations": tuple(map(tuple, row["reservations"]))})
                                          for row in raw.get("resources", ()))})


def evaluate(raw):
    snapshot = from_snapshot(raw)
    result = solve(snapshot, Settings(seconds=2))
    verification = []
    for key in ("baseline", "optimized"):
        if item := result[key]:
            check(snapshot, tuple(Run(**row) for row in item["runs"]), expected_score=item["score"])
            verification.append(key)
    return {**result, "sourceRevision": snapshot.revision, "verification": verification}


if __name__ == "__main__":
    payload = sys.stdin.buffer.read(400001)
    if len(payload) > 400000:
        raise SystemExit("Planning snapshot exceeds the scope envelope")
    print(json.dumps(evaluate(json.loads(payload)), allow_nan=False, separators=(",", ":")))
