"""Independent Phase 2 checker replay of the Phase 3E.1 R12 reference."""

import unittest
from dataclasses import replace

from .checker import InvalidSchedule, check
from .contract import Capability, Demand, Line, Lot, Material, Order, Profile, Run, Snapshot, Transition


class OpportunityReference(unittest.TestCase):
    def test_r12_approved_intervals_and_material_timing(self):
        def order(key, purpose, original, mandatory):
            lot = Lot(key, 2, ((key, 2),) if purpose == "customer" else (),
                      staging=(("plastic", 2),), continuous_lines=("line",))
            return Order(key, "pipe", "pipe", 2, ((lot,),), purpose=purpose,
                         original=original, protected=mandatory, mandatory=mandatory)

        snapshot = Snapshot(
            "R12", 6, 3600,
            (Line("line", "pipe", ((0, 6),)),),
            (Capability("line", "pipe", 1),),
            (order("customer", "customer", ("line", 0, 2), True),
             order("required", "replenishment", ("line", 2, 4), True),
             order("optional", "optional", None, False)),
            (Demand("customer", 2, authorized_delivery=3, delivery_lead=0, product="pipe"),),
            materials=(Material("plastic", 6),),
            transitions=(Transition("line", "pipe", "pipe", Profile("verified", "R12", scrap=())),),
        )
        fixed = (Run("customer", "line", 0, 0, 2), Run("required", "line", 2, 2, 4))
        candidate = (*fixed, Run("optional", "line", 4, 4, 6))
        baseline, extended = check(snapshot, fixed), check(snapshot, candidate)
        self.assertEqual(baseline.demand, extended.demand)
        self.assertEqual(baseline.occupancy, extended.occupancy[:2])
        moved_customer = (Run("customer", "line", 1, 1, 3), *candidate[1:])
        with self.assertRaisesRegex(InvalidSchedule, "Protected interval changed"):
            check(snapshot, moved_customer)
        self.assertEqual(tuple(run.end for run in fixed), (2, 4))
        late = replace(snapshot, materials=(Material("plastic", 4, ((5, 2),)),))
        self.assertEqual(check(late, fixed).demand, check(snapshot, fixed).demand)
        with self.assertRaisesRegex(InvalidSchedule, "[Mm]aterial"):
            check(late, candidate)
        held = replace(snapshot, lines=(replace(snapshot.lines[0], holds=((4, 5),)),))
        self.assertEqual(check(held, fixed).demand, check(snapshot, fixed).demand)
        with self.assertRaisesRegex(InvalidSchedule, "maintenance"):
            check(held, candidate)

    def test_recovery_and_replacement_keep_the_fixed_service_baseline(self):
        prior = Order("prior", "pipe", "pipe", 20,
                      ((Lot("prior", 20, continuous_lines=("extrusion",)),),),
                      purpose="replenishment", mandatory=True, protected=True,
                      original=("extrusion", 0, 1))

        def customer(key, quantity, resource, raw):
            return Order(key, "pipe", "pipe", quantity,
                         ((Lot(key, quantity, (("customer", quantity),),
                               staging=(("resin", raw),), continuous_lines=(resource,),
                               allowed_lines=(resource,)),),), mandatory=True)

        snapshot = Snapshot(
            "REC01", 9, 3600,
            (Line("extrusion", "pipe", ((0, 9),)), Line("finish", "pipe", ((0, 9),))),
            (Capability("extrusion", "pipe", 20), Capability("finish", "pipe", 60)),
            (prior, customer("replacement", 100, "extrusion", 200)),
            (Demand("customer", 100, authorized_delivery=8, delivery_lead=1, product="pipe"),),
            materials=(Material("resin", 200),),
            transitions=tuple(Transition(line, "pipe", "pipe", Profile("verified", line, scrap=()))
                              for line in ("extrusion", "finish")),
        )
        fixed = Run("prior", "extrusion", 0, 0, 1)
        new = check(snapshot, (fixed, Run("replacement", "extrusion", 2, 2, 7)))
        combined = replace(snapshot,
                           orders=(prior, customer("recovered", 60, "finish", 10),
                                   customer("remaining", 40, "extrusion", 80)))
        paths = (Run("recovered", "finish", 2, 2, 3), Run("remaining", "extrusion", 3, 3, 5))
        mixed = check(combined, (fixed, *paths))
        self.assertEqual(new.occupancy[0], mixed.occupancy[0])
        self.assertEqual(sum(r.end - r.production for r in paths), 3)
        with self.assertRaisesRegex(InvalidSchedule, "Material shortage"):
            check(replace(combined, materials=(Material("resin", 89),)), (fixed, *paths))
        with self.assertRaisesRegex(InvalidSchedule, "Protected interval changed"):
            check(combined, (Run("prior", "extrusion", 1, 1, 2), *paths))
