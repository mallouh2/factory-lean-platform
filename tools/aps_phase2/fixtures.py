"""Controlled snapshots. These inputs never come from operational records."""

from itertools import product
from random import Random

from .contract import Capability, Demand, Line, Lot, Material, Order, Profile, Snapshot, Transition


ZERO = Profile("verified", "fixture-zero", scrap=())
BASIC = Profile("basic", "fixture-basic", scrap=())


def standard(row_id, family, quantity, *, deadline=None, release=0, priority=0, continuous_lines=("L",), **options):
    order = Order(row_id, family, family, quantity,
                  ((Lot(row_id, quantity, ((row_id, quantity),), continuous_lines=continuous_lines),),),
                  release, priority=priority, mandatory=True, **options)
    return order, Demand(row_id, quantity, priority, authorized_delivery=deadline, delivery_lead=0, product=family)


def reference():
    orders, demands = zip(standard("A", "R", 40, deadline=5, continuous_lines=("L1", "L2")),
                          standard("B", "B", 60, deadline=10, priority=1, continuous_lines=("L1", "L2")),
                          standard("C", "R2", 30, deadline=12, release=3, priority=1, continuous_lines=("L1",)))
    orders = (*orders[:2], Order("C", "R2", "R", 30, orders[2].shapes, 3, priority=1, mandatory=True))
    transitions = [
        Transition(line, a, b, ZERO)
        for line in ("L1", "L2") for a, b in (("R", "R"), ("B", "B"))
    ]
    for line, before, after, ticks, scrap in (
        ("L1", "R", "B", 2, 4), ("L1", "B", "R", 2, 7),
        ("L2", "R", "B", 3, 4), ("L2", "B", "R", 2, 6),
    ):
        transitions.append(Transition(line, before, after, Profile("manual", "reference-v1", ((0, ticks),),
                                                                   (("setup", scrap),))))
    return Snapshot("reference-v1", 15, 60,
                    (Line("L1", "R", ((0, 15),), ((9, 10),)), Line("L2", "B", ((0, 15),))),
                    (Capability("L1", "R", 10), Capability("L1", "B", 20), Capability("L1", "R2", 10),
                     Capability("L2", "R", 5), Capability("L2", "B", 6)),
                    orders, demands, transitions=tuple(transitions), mass_quantum_kg="0.1")


def enumerate_reference():
    """Independent brute force over the original hand-worked fixture domains."""
    duration = {"A": (4, 8), "B": (3, 10), "C": (3, None)}
    color = {"A": "R", "B": "B", "C": "R"}
    directed = ({"RB": (2, 4), "BR": (2, 7)}, {"RB": (3, 4), "BR": (2, 6)})
    domains = []
    for job, release in (("A", 0), ("B", 0), ("C", 3)):
        domain = []
        for line, length in enumerate(duration[job]):
            if length is None:
                continue
            for start, setup in product(range(release, 16), (0, 2, 3)):
                end = start + setup + length
                if end <= 15 and (line != 0 or start >= 10 or end <= 9):
                    domain.append((line, start, end, setup, job))
        domains.append(domain)
    examined = feasible = optimal_count = 0
    optimal = None
    for placements in product(*domains):
        examined += 1
        scrap = 0
        valid = True
        for line, initial in enumerate(("R", "B")):
            previous, last = initial, 0
            for _, start, end, setup, job in sorted(p for p in placements if p[0] == line):
                need, waste = directed[line].get(previous + color[job], (0, 0))
                if start < last or need != setup:
                    valid = False
                    break
                previous, last = color[job], end
                scrap += waste
        if not valid:
            continue
        feasible += 1
        a, b, c = [max(0, place[2] - due) for place, due in zip(placements, (5, 10, 12))]
        score = (a, int(b > 0) + int(c > 0), b + c, max(r[2] for r in placements),
                 sum(r[3] for r in placements), scrap)
        if optimal is None or score < optimal:
            optimal, optimal_count = score, 1
        elif score == optimal:
            optimal_count += 1
    return examined, feasible, optimal_count, optimal


def generated(size, line_count, density, horizon, split_every=0, family_count=4, seed=17):
    rng = Random(seed)
    lines = tuple(Line(f"L{i}", f"P{i % family_count}", ((0, horizon),),
                       ((horizon // 2, horizon // 2 + 3 + i % 4),)) for i in range(line_count))
    families = tuple(f"P{i}" for i in range(family_count))
    caps = tuple(Capability(line.id, family, 4 + rng.randrange(6), basic=BASIC)
                 for family in families for i, line in enumerate(lines)
                 if i == int(family[1:]) % line_count or rng.random() < density)
    transitions = tuple(Transition(line.id, before, after, Profile(
        "manual", "fixture-directed", ((0, 1 + rng.randrange(3)),), (("setup", 1),)))
        for line in lines for before in families for after in families if before != after and rng.random() < density)
    orders, demands = [], []
    continuous = tuple(line.id for line in lines)
    for i in range(size):
        key = f"J{i:03}"
        family = rng.choice(families)
        quantity = 20 + 2 * rng.randrange(8)
        release = rng.randrange(horizon // 3)
        deadline = release + 9 + rng.randrange(max(1, horizon // 4))
        order, demand = standard(key, family, quantity, deadline=deadline, release=release, priority=i % 3)
        if split_every and i % split_every == 0:
            half = quantity // 2
            split = (Lot(key + "a", half, ((key, half),), (("resin", half),), continuous_lines=continuous),
                     Lot(key + "b", half, ((key, half),), (("resin", half),), continuous_lines=continuous))
            shapes = ((Lot(key, quantity, ((key, quantity),), (("resin", quantity),), continuous_lines=continuous),), split)
        else:
            shapes = ((Lot(key, quantity, ((key, quantity),), (("resin", quantity),), continuous_lines=continuous),),)
        orders.append(Order(key, family, family, quantity, shapes, release, priority=i % 3, age=i,
                            split_permitted=len(shapes) > 1))
        demands.append(demand)
    total = sum(order.quantity for order in orders)
    return Snapshot(f"generated-{seed}-{size}-{line_count}-{density}-{horizon}-{split_every}-{family_count}", horizon, 60,
                    lines, caps, tuple(orders), tuple(demands),
                    (Material("resin", total * 3 // 4, ((horizon // 3, total),)),), transitions)
