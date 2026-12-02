from dataclasses import asdict, replace
import unittest

from .baseline import dispatch
from .checker import InvalidSchedule, check
from .contract import Capability, Demand, Line, Lot, Material, Order, Profile, Resource, Restart, Run, Snapshot, Transition, units
from .fixtures import BASIC, ZERO, enumerate_reference, reference, standard
from .solver import Settings, advisory_alternative, solve
from .shadow import evaluate


class PilotTests(unittest.TestCase):
    def test_independent_reference_and_cp_sat(self):
        self.assertEqual(enumerate_reference(), (12_342, 253, 5, (0, 0, 0, 10, 0, 0)))
        result = solve(reference())
        self.assertEqual(result["status"], "optimal", result)
        baseline, candidate = (dict(result[key]["score"]) for key in ("baseline", "optimized"))
        self.assertEqual((baseline["makespan"], baseline["late:1"], baseline["setup_ticks"], baseline["scrap_quanta"]),
                         (15, 3, 4, 11))
        self.assertEqual((candidate["makespan"], candidate["late:1"], candidate["setup_ticks"], candidate["scrap_quanta"]),
                         (10, 0, 0, 0))
        self.assertEqual({row["lot"]: row["line"] for row in result["optimized"]["runs"]},
                         {"A": "L1", "B": "L2", "C": "L1"})
        self.assertTrue(all(stage["proven"] and stage["relative_gap"] == 0 for stage in result["stages"]))

    def test_checker_rejects_capacity_direction_rate_and_misreported_score(self):
        scenario = reference()
        runs, _ = dispatch(scenario)
        invalid = (
            (*runs, runs[0]),
            tuple(replace(row, line="L2") if row.lot == "C" else row for row in runs),
            tuple(replace(row, staging=9) if row.lot == "C" else row for row in runs),
            tuple(replace(row, production=11) if row.lot == "C" else row for row in runs),
            tuple(replace(row, end=8) if row.lot == "B" else row for row in runs),
        )
        for candidate in invalid:
            with self.subTest(candidate=candidate), self.assertRaises(InvalidSchedule):
                check(scenario, candidate)
        with self.assertRaisesRegex(InvalidSchedule, "objective"):
            check(scenario, runs, expected_score=(("makespan", 2),))

    def test_protected_interval_and_maintenance(self):
        scenario = reference()
        a = replace(scenario.orders[0], original=("L1", 0, 4))
        scenario = replace(scenario, orders=(a, *scenario.orders[1:]), protection_until=3)
        result = solve(scenario)
        self.assertEqual(result["status"], "optimal", result)
        rows = tuple(Run(**row) for row in result["optimized"]["runs"])
        with self.assertRaisesRegex(InvalidSchedule, "Protected"):
            check(scenario, tuple(replace(row, staging=1, production=1, end=5) if row.lot == "A" else row for row in rows))
        held = replace(scenario, lines=(replace(scenario.lines[0], holds=((0, 1), (9, 10))), scenario.lines[1]))
        result = solve(held)
        self.assertEqual(result["status"], "infeasible", result)

    def test_overlap_deduplicates_physical_requirements_and_keeps_elapsed_separate(self):
        change = Profile("manual", "C", ((0, 9),), (("physical", 10),), (("physical", "resin", 2),))
        restart = Profile("learned", "R", ((5, 14),), (("physical", 10),), (("physical", "resin", 2),))
        order, demand = standard("A", "R", 10)
        lot = replace(order.shapes[0][0], continuous_lines=(), restarts=(Restart("L", restart, True, "startup"),))
        order = replace(order, shapes=((lot,),))
        snapshot = Snapshot("overlap", 24, 60, (Line("L", "B", ((0, 24),)),),
                            (Capability("L", "R", 10),), (order,), (demand,),
                            (Material("resin", 2),), (Transition("L", "B", "R", change),))
        result = solve(snapshot)
        self.assertEqual(result["status"], "optimal", result)
        row = result["optimized"]["occupancy"][0]
        self.assertEqual(row["physical_context"], "startup")
        self.assertEqual((row["setup_ticks"], row["reserved_before_production"], row["end"], row["scrap_quanta"]),
                         (14, 14, 15, 10))
        serial_lot = replace(lot, restarts=(Restart("L", replace(restart, blocking=((0, 12),))),))
        serial = replace(snapshot, orders=(replace(order, shapes=((serial_lot,),)),))
        result = solve(serial)
        row = result["optimized"]["occupancy"][0]
        self.assertEqual((row["setup_ticks"], row["end"]), (21, 22))

    def test_basic_and_advanced_capacity_do_not_cover_an_unresolved_mandatory_restart(self):
        order, demand = standard("A", "R", 10)
        basic = replace(BASIC, scrap=None)
        snapshot = Snapshot("occupancy-contract", 3, 60, (Line("L", "B", ((0, 3),)),),
                            (Capability("L", "R", 10, basic=basic),), (order,), (demand,))
        lot = replace(order.shapes[0][0], continuous_lines=(), basic_nominal_lines=("L",))
        nominal = replace(snapshot, orders=(replace(order, shapes=((lot,),)),))
        row = solve(nominal)["optimized"]["occupancy"][0]
        self.assertEqual((row["physical_context"], row["setup_ticks"]), ("basic_nominal", 0))
        self.assertIsNone(row["scrap_quanta"])

        startup = Profile("manual", "approved-occupancy", ((0, 2),))
        covered = replace(lot, basic_nominal_lines=(), restarts=(Restart("L", startup, True, "startup"),))
        startup_scenario = replace(snapshot, orders=(replace(order, shapes=((covered,),)),))
        report = solve(startup_scenario)["optimized"]
        self.assertEqual(dict(report["score"])["makespan"], 3)
        self.assertEqual(report["occupancy"][0]["physical_context"], "startup")
        self.assertTrue({"basic", "manual"} <= {source for source, _ in report["occupancy"][0]["sources"]})
        self.assertIsNone(report["occupancy"][0]["scrap_quanta"])

        combined = Transition("L", "B", "R", replace(startup, includes_restart=True))
        # A combined standard provides time and no scrap. Use its actual source
        # even when the same lot has a separate Basic fallback on that line.
        advanced = replace(nominal, transitions=(combined,))
        result = solve(advanced)["optimized"]
        self.assertEqual(result["occupancy"][0]["physical_context"], "covered_by_combined_allowance")
        self.assertNotIn("conditional_future_restart_unknown", result["limitations"])
        self.assertIsNone(result["occupancy"][0]["scrap_quanta"])
        unknown = replace(lot, basic_nominal_lines=(), unverified_restart_lines=("L",))
        blocked = replace(advanced, orders=(replace(order, shapes=((unknown,),)),))
        self.assertEqual(solve(blocked)["status"], "infeasible")
        with self.assertRaisesRegex(InvalidSchedule, "missing occupancy"):
            check(blocked, (Run("A", "L", 0, 2, 3),))

    def combined(self, *, receipt=True, override=True, complete=True):
        lots = (Lot("A", 60, (("a", 60),), (("resin", 12),), ("L1",), continuous_lines=("L1",)),
                Lot("B", 40, (("b", 40),), (("resin", 8),), ("L2",),
                    continuous_lines=("L2",), economic_overrides=("L2",) if override else ()))
        combined = Order("PO", "R", "R", 100, (lots,), mandatory=True, split_permitted=True)
        extra = Demand("extra", 20, authorized_delivery=12, delivery_lead=1, shipment="S",
                       external_quantity=20 if complete else 0, external_ready=11 if complete else None)
        return Snapshot("combined", 15, 60,
                        (Line("L1", "R", ((0, 15),), ((6, 9),)), Line("L2", "R", ((0, 15),))),
                        (Capability("L1", "R", 10, increment=10, physical_minimum=30, basic=BASIC),
                         Capability("L2", "R", 10, increment=10, physical_minimum=30, economic_minimum=50, basic=BASIC)),
                        (combined,), (Demand("a", 60, authorized_delivery=8, delivery_lead=1, product="R"),
                                      Demand("b", 40, authorized_delivery=12, delivery_lead=1, shipment="S", product="R"), extra),
                        (Material("resin", 14, ((0, -2), (6, 8 if receipt else 0))),))

    def test_combined_split_material_and_complete_shipment(self):
        result = solve(self.combined())
        self.assertEqual(result["status"], "optimal", result)
        self.assertEqual({row["lot"]: row["staging"] for row in result["optimized"]["runs"]}, {"A": 0, "B": 6})
        items = {row["id"]: row for row in result["optimized"]["demand"]}
        self.assertEqual((items["a"]["production_ready"], items["a"]["estimated_delivery"]), (6, 7))
        self.assertEqual((items["b"]["production_ready"], items["b"]["estimated_delivery"]), (11, 12))
        self.assertEqual(items["extra"]["production_ready"], 11)
        self.assertEqual(solve(self.combined(receipt=False))["status"], "infeasible")
        self.assertEqual(solve(self.combined(override=False))["status"], "infeasible")
        missing = solve(self.combined(complete=False))
        self.assertIsNone(next(row["estimated_delivery"] for row in missing["optimized"]["demand"] if row["id"] == "b"))
        with self.assertRaisesRegex(InvalidSchedule, "Material shortage"):
            check(self.combined(), (Run("A", "L1", 0, 0, 6), Run("B", "L2", 0, 0, 4)))

    def test_unauthorized_split_line_and_over_allocation_are_rejected(self):
        snapshot = self.combined()
        with self.assertRaisesRegex(ValueError, "Split is not authorized"):
            solve(replace(snapshot, orders=(replace(snapshot.orders[0], split_permitted=False),)))
        with self.assertRaisesRegex(InvalidSchedule, "Run shape"):
            check(snapshot, (Run("A", "L1", 0, 0, 6),))
        with self.assertRaisesRegex(ValueError, "Allocations exceed"):
            solve(replace(snapshot, demands=(replace(snapshot.demands[0], quantity=59), *snapshot.demands[1:])))

    def test_unknown_estimates_and_delivery_lead_remain_unknown(self):
        order, demand = standard("A", "R", 10, deadline=4)
        demand = replace(demand, delivery_lead=None)
        fallback = replace(BASIC, scrap=None, blocking=((0, 1),))
        scenario = Snapshot("unknown", 8, 60, (Line("L", "R", ((0, 8),)),),
                            (Capability("L", "R", 10, basic=fallback),), (order,), (demand,))
        result = solve(scenario)
        self.assertEqual(result["status"], "optimal", result)
        self.assertIn("basic_planning_fallback", result["optimized"]["limitations"])
        self.assertIsNone(result["optimized"]["demand"][0]["required_ready"])
        self.assertIsNone(result["optimized"]["occupancy"][0]["scrap_quanta"])
        self.assertNotIn("scrap_quanta", dict(result["optimized"]["score"]))
        self.assertEqual(solve(replace(scenario, capabilities=(replace(scenario.capabilities[0], basic=None),)))["status"],
                         "infeasible")
        unverified = replace(order.shapes[0][0], continuous_lines=())
        self.assertEqual(solve(replace(scenario, orders=(replace(order, shapes=((unverified,),)),)))["status"],
                         "infeasible")

    def test_shared_tool_capacity_and_existing_occupancy(self):
        scenario = reference()
        orders = tuple(replace(order, shapes=((replace(order.shapes[0][0], resources=(("die", 1),)),),))
                       if order.id in ("A", "B") else order for order in scenario.orders)
        shared = replace(scenario, orders=orders, resources=(Resource("die", 1, ((14, 15, 1),)),))
        result = solve(shared)
        self.assertEqual(result["status"], "optimal", result)
        concurrent = (Run("A", "L1", 0, 0, 4), Run("B", "L2", 0, 0, 10), Run("C", "L1", 4, 4, 7))
        with self.assertRaisesRegex(InvalidSchedule, "Secondary resource"):
            check(shared, concurrent)
        self.assertGreater(dict(result["optimized"]["score"])["makespan"], 10)

    def test_soft_dates_hard_limits_and_delivery_requirement_semantics(self):
        scenario = reference()
        hard = replace(scenario.demands[2], ready_limit=2)
        self.assertEqual(solve(replace(scenario, demands=(*scenario.demands[:2], hard)))["status"], "infeasible")
        soft = replace(hard, ready_limit=None, authorized_delivery=None, requested_delivery=2)
        result = solve(replace(scenario, demands=(*scenario.demands[:2], soft)))
        self.assertEqual(result["status"], "optimal", result)
        row = next(row for row in result["optimized"]["demand"] if row["id"] == "C")
        self.assertIsNone(row["authorized"])
        self.assertGreater(row["estimated_delivery"], 2)

    def test_scale_of_quantities_and_rate(self):
        self.assertEqual(units("1.001", "0.001"), 1001)
        for invalid in ("-1", "0.0001", "NaN", "1e100", "1e100000000", 0.5):
            with self.assertRaises(ValueError):
                units(invalid, "0.001")
        for tick, rate_qty, rate_ticks, expected in ((60, 12, 1, 9), (1, 12, 60, 515)):
            order, demand = standard("A", "R", 103)
            snapshot = Snapshot("units", 600, tick, (Line("L", "R", ((0, 600),)),),
                                (Capability("L", "R", rate_qty, rate_ticks, basic=BASIC),), (order,), (demand,))
            result = solve(snapshot)
            self.assertEqual(dict(result["optimized"]["score"])["makespan"], expected)

    def test_timeout_and_bounds_are_distinct_from_infeasibility(self):
        limited = solve(reference(), Settings(seconds=0.00001))
        self.assertEqual(limited["status"], "timeout")
        self.assertEqual(limited["recommendation"], "checked_dispatch")
        restricted = solve(reference(), Settings(arc_limit=1))
        self.assertEqual(restricted["status"], "execution_failure")
        self.assertEqual(restricted["recommendation"], "checked_dispatch")

    def test_checked_dispatch_retained_on_full_objective_tie(self):
        order, demand = standard("A", "R", 10, continuous_lines=("L",))
        scenario = Snapshot("dispatch-tie", 8, 60, (Line("L", "R", ((0, 8),)),),
                            (Capability("L", "R", 10, basic=BASIC),), (order,), (demand,))
        outcome = evaluate(asdict(scenario))
        self.assertEqual(outcome["status"], "optimal")
        self.assertEqual(outcome["verification"], ["baseline", "optimized"])
        self.assertEqual(outcome["baseline"]["score"], outcome["optimized"]["score"])
        self.assertEqual(outcome["recommendation"], "checked_dispatch")

    def test_stability_and_advisory_alternative(self):
        order, demand = standard("A", "R", 40, deadline=9, original=("L1", 1, 5),
                                 continuous_lines=("L1", "L2"))
        snapshot = Snapshot("stability", 10, 60, (Line("L1", "R", ((0, 10),)), Line("L2", "R", ((0, 10),))),
                            (Capability("L1", "R", 10, basic=BASIC), Capability("L2", "R", 20, basic=BASIC)),
                            (order,), (demand,))
        primary = solve(snapshot)
        self.assertEqual(dict(primary["optimized"]["score"])["plan_changes"], 0)
        option = advisory_alternative(snapshot, primary)
        self.assertEqual(option["score_delta"]["makespan"], -3)
        self.assertEqual(option["schedule_changes"][0]["order"], "A")
        self.assertEqual(option["schedule"]["runs"][0]["line"], "L2")
        self.assertEqual(option["delivery_impact"][0]["after"], 2)
        with self.assertRaisesRegex(ValueError, "match"):
            advisory_alternative(replace(snapshot, revision="stale"), primary)

    def test_priority_and_active_unknown_capacity(self):
        high, high_demand = standard("A", "R", 40, deadline=4)
        low, low_demand = standard("B", "R", 40, deadline=4, priority=1)
        snapshot = Snapshot("priority", 4, 60, (Line("L", "R", ((0, 4),)),),
                            (Capability("L", "R", 10, basic=BASIC),),
                            (replace(low, mandatory=False), replace(high, mandatory=False)), (low_demand, high_demand))
        result = solve(snapshot)
        self.assertEqual(result["optimized"]["runs"][0]["lot"], "A")
        unavailable = solve(replace(snapshot, lines=(replace(snapshot.lines[0], release=4),)))
        self.assertEqual(unavailable["optimized"]["runs"], [])
        self.assertEqual(len(unavailable["optimized"]["excluded"]), 2)

    def controlled_integrated(self):
        source = self.combined()
        parent = source.orders[0]
        first, second = parent.shapes[0]
        startup = Profile("manual", "controlled-startup", ((0, 1),), (("startup", 1),))
        restart = Profile("manual", "controlled-restart", ((1, 3),), (("restart", 3),))
        first = replace(first, continuous_lines=(), restarts=(Restart("L1", startup, True, "startup"),))
        second = replace(second, continuous_lines=(), restarts=(Restart("L2", restart, True),))
        parent = replace(parent, shapes=((first, second),))
        # L1 has an active hold, a pinned approved run and a timed Maintenance
        # reservation. L2 changes configuration and restarts with shared time.
        lines = (replace(source.lines[0], holds=((0, 3), (7, 8))), replace(source.lines[1], initial="BLUE"))
        cap = (source.capabilities[0], replace(source.capabilities[1], rate_quantity=20))
        change = Profile("manual", "controlled-changeover", ((0, 2),), (("changeover", 2),))
        pinned, pinned_demand = standard("PIN", "R", 30, deadline=8, priority=1, continuous_lines=("L1",),
                                         original=("L1", 3, 6), protected=True)
        demands = (replace(source.demands[0], priority=1, authorized_delivery=15), *source.demands[1:], pinned_demand)
        extra = Order("WITHHELD", "Q", "Q", 10, ((Lot("WITHHELD", 10),),), purpose="replenishment")
        return replace(source, revision="controlled-canonical-wire", lines=lines,
                       capabilities=cap, orders=(parent, pinned, extra), demands=demands,
                       transitions=(Transition("L2", "BLUE", "R", change),))

    def test_integrated_controlled_split_and_overlap(self):
        fixture = self.controlled_integrated()
        result = evaluate(asdict(fixture))
        self.assertEqual(result["verification"], ["baseline", "optimized"])
        self.assertEqual(result["sourceRevision"], fixture.revision)
        chosen = result["optimized"]
        self.assertEqual({row["lot"] for row in chosen["runs"]}, {"A", "B", "PIN"})
        runs = {row["lot"]: row for row in chosen["runs"]}
        self.assertEqual((runs["PIN"]["staging"], runs["PIN"]["end"]), (3, 6))
        self.assertGreaterEqual(runs["A"]["staging"], 8)
        self.assertEqual(next(row["setup_ticks"] for row in chosen["occupancy"] if row["lot"] == "A"), 1)
        occupancy = next(row for row in chosen["occupancy"] if row["lot"] == "B")
        self.assertEqual((occupancy["setup_ticks"], occupancy["physical_context"], occupancy["scrap_quanta"]),
                         (3, "restart", 5))
        self.assertEqual(chosen["excluded"][0]["order"], "WITHHELD")


if __name__ == "__main__":
    unittest.main()
