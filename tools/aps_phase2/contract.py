"""Immutable input and output records for the offline scheduling pilot."""

from dataclasses import asdict, dataclass
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from hashlib import sha256
import json

LIMIT = 2**50  # Leaves room for integer sums and exact objective reporting.


def units(value: str, quantum: str) -> int:
    """Convert exact decimal input to quanta. Never round inventory or timestamps."""
    if any(type(text) is not str or len(text) > 80 for text in (value, quantum)):
        raise ValueError("Physical input must be bounded decimal text")
    try:
        amount, step = Decimal(value), Decimal(quantum)
        if not amount.is_finite() or not step.is_finite() or amount < 0 or step <= 0:
            raise ValueError("Invalid physical value")
        if any(abs(number.as_tuple().exponent) > 60 for number in (amount, step)):
            raise ValueError("Decimal exponent exceeds the pilot scale")
        ratio = Fraction(amount) / Fraction(step)
        if ratio.denominator != 1 or ratio.numerator >= LIMIT:
            raise ValueError("Value exceeds scale or precision")
        return ratio.numerator
    except (InvalidOperation, OverflowError, ZeroDivisionError) as error:
        raise ValueError("Invalid decimal input") from error


@dataclass(frozen=True)
class Profile:
    source: str
    revision: str
    # Half-open line-blocking offsets. The caller has resolved applicability.
    blocking: tuple[tuple[int, int], ...] = ()
    # (physical attribution key, quantity in scrap quanta). None is unknown.
    scrap: tuple[tuple[str, int], ...] | None = None
    # Incremental requirement above the pinned BOM, by unique physical coverage.
    material: tuple[tuple[str, str, int], ...] | None = ()
    includes_restart: bool = False


@dataclass(frozen=True)
class Line:
    id: str
    initial: str
    windows: tuple[tuple[int, int], ...]
    holds: tuple[tuple[int, int], ...] = ()
    release: int = 0


@dataclass(frozen=True)
class Capability:
    line: str
    product: str
    rate_quantity: int
    rate_ticks: int = 1
    increment: int = 1
    physical_minimum: int = 1
    economic_minimum: int = 0
    basic: Profile | None = None


@dataclass(frozen=True)
class Transition:
    line: str
    before: str
    after: str
    profile: Profile


@dataclass(frozen=True)
class Restart:
    line: str
    profile: Profile
    parallel_verified: bool = False
    kind: str = "restart"


@dataclass(frozen=True)
class Lot:
    id: str
    quantity: int
    allocations: tuple[tuple[str, int], ...] = ()
    staging: tuple[tuple[str, int], ...] = ()
    allowed_lines: tuple[str, ...] = ()
    # Absence of a verified context is unknown, even on the same product.
    continuous_lines: tuple[str, ...] = ()
    restarts: tuple[Restart, ...] = ()
    unverified_restart_lines: tuple[str, ...] = ()
    economic_overrides: tuple[str, ...] = ()
    resources: tuple[tuple[str, int], ...] = ()
    basic_nominal_lines: tuple[str, ...] = ()


@dataclass(frozen=True)
class Order:
    id: str
    product: str
    configuration: str
    quantity: int
    shapes: tuple[tuple[Lot, ...], ...]
    release: int = 0
    purpose: str = "customer"
    priority: int = 0
    age: int = 0
    mandatory: bool = False
    # Existing assignment in release/staging-to-end ticks.
    original: tuple[str, int, int] | None = None
    protected: bool = False
    split_permitted: bool = False


@dataclass(frozen=True)
class Demand:
    id: str
    quantity: int
    priority: int = 0
    requested_delivery: int | None = None
    authorized_delivery: int | None = None
    delivery_lead: int | None = None
    shipment: str | None = None  # Equal nonempty keys form a complete shipment.
    external_quantity: int = 0
    external_ready: int | None = None
    buffer: int = 0
    ready_limit: int | None = None  # Separately authorized hard production limit.
    product: str | None = None

    @property
    def delivery_target(self):
        return self.authorized_delivery if self.authorized_delivery is not None else self.requested_delivery

    @property
    def ready_deadline(self):
        target = self.delivery_target
        return None if target is None or self.delivery_lead is None else target - self.delivery_lead


@dataclass(frozen=True)
class Material:
    pool: str
    opening: int
    # Positive verified receipts, negative external reservations/debits.
    events: tuple[tuple[int, int], ...] = ()


@dataclass(frozen=True)
class Resource:
    id: str
    capacity: int
    # Verified secondary load unavailable to the solver (from, to, units).
    reservations: tuple[tuple[int, int, int], ...] = ()


@dataclass(frozen=True)
class Snapshot:
    revision: str
    horizon: int
    tick_seconds: int
    lines: tuple[Line, ...]
    capabilities: tuple[Capability, ...]
    orders: tuple[Order, ...]
    demands: tuple[Demand, ...] = ()
    materials: tuple[Material, ...] = ()
    transitions: tuple[Transition, ...] = ()
    protection_until: int = 0
    quantity_quantum: str = "1"
    mass_quantum_kg: str = "0.001"
    resources: tuple[Resource, ...] = ()

    @property
    def fingerprint(self):
        payload = json.dumps(asdict(self), sort_keys=True, separators=(",", ":"))
        return sha256(payload.encode()).hexdigest()


@dataclass(frozen=True)
class Run:
    lot: str
    line: str
    staging: int
    production: int
    end: int


def unique(rows, key):
    result = {key(row): row for row in rows}
    if len(result) != len(rows):
        raise ValueError("Duplicate snapshot identity")
    return result


def exact_int(value, low=0, high=LIMIT):
    if type(value) is not int or not low <= value < high:
        raise ValueError("Unsafe integer value")
    return value


def length_union(intervals):
    end = total = 0
    for left, right in sorted(intervals):
        total += max(0, right - max(left, end))
        end = max(end, right)
    return total


def index(snapshot):
    """Check authoritative input shape before any preprocessing or optimization."""
    h = exact_int(snapshot.horizon, 1)
    exact_int(snapshot.tick_seconds, 1)
    exact_int(snapshot.protection_until, high=h + 1)
    units(snapshot.quantity_quantum, snapshot.quantity_quantum)
    units(snapshot.mass_quantum_kg, snapshot.mass_quantum_kg)
    if not snapshot.revision:
        raise ValueError("Missing snapshot revision")
    lines = unique(snapshot.lines, lambda row: row.id)
    caps = unique(snapshot.capabilities, lambda row: (row.line, row.product))
    orders = unique(snapshot.orders, lambda row: row.id)
    demands = unique(snapshot.demands, lambda row: row.id)
    pools = unique(snapshot.materials, lambda row: row.pool)
    resources = unique(snapshot.resources, lambda row: row.id)
    transitions = unique(snapshot.transitions, lambda row: (row.line, row.before, row.after))
    lots = {}

    def check_profile(profile):
        if profile.source not in {"manual", "learned", "basic", "verified"} or not profile.revision:
            raise ValueError("Missing estimate provenance")
        if type(profile.blocking) is not tuple:
            raise ValueError("Unverified occupancy")
        for start, end in profile.blocking:
            exact_int(start)
            exact_int(end, start + 1)
        for key, amount in profile.scrap or ():
            if not key:
                raise ValueError("Missing physical scrap identity")
            exact_int(amount)
        for key, pool, amount in profile.material or ():
            if not key or pool not in pools:
                raise ValueError("Unverified material coverage")
            exact_int(amount)
        unique(profile.scrap or (), lambda row: row[0])
        unique(profile.material or (), lambda row: row[:2])

    for line in lines.values():
        exact_int(line.release, high=h + 1)
        for group in (line.windows, line.holds):
            for start, end in group:
                exact_int(start)
                exact_int(end, start + 1, h + 1)
    for resource in resources.values():
        exact_int(resource.capacity, 1)
        for left, right, demand in resource.reservations:
            exact_int(left)
            exact_int(right, left + 1, h + 1)
            exact_int(demand, 1, resource.capacity + 1)
    for pool in pools.values():
        exact_int(pool.opening)
        for tick, amount in pool.events:
            exact_int(tick, high=h + 1)
            exact_int(amount, -LIMIT)
        if pool.opening + sum(abs(amount) for _, amount in pool.events) >= LIMIT:
            raise ValueError("Unsafe cumulative supply")
    for cap in caps.values():
        if cap.line not in lines:
            raise ValueError("Unknown capability line")
        for number in (cap.rate_quantity, cap.rate_ticks, cap.increment, cap.physical_minimum):
            exact_int(number, 1)
        exact_int(cap.economic_minimum)
        if cap.basic:
            check_profile(cap.basic)
            if cap.basic.source != "basic":
                raise ValueError("Basic fallback must be identified")
    for trans in transitions.values():
        if trans.line not in lines:
            raise ValueError("Unknown transition line")
        check_profile(trans.profile)
    for demand in demands.values():
        exact_int(demand.quantity, 1)
        exact_int(demand.external_quantity, high=demand.quantity + 1)
        exact_int(demand.priority)
        exact_int(demand.buffer)
        for tick in (demand.authorized_delivery, demand.requested_delivery):
            if tick is not None:
                exact_int(tick, -LIMIT)
        for tick in (demand.delivery_lead, demand.external_ready, demand.ready_limit):
            if tick is not None:
                exact_int(tick)
        if demand.external_quantity and demand.external_ready is None:
            raise ValueError("External stock lacks verified readiness")
    total_allocations = {key: demand.external_quantity for key, demand in demands.items()}
    for order in orders.values():
        exact_int(order.quantity, 1)
        exact_int(order.release, high=h + 1)
        exact_int(order.priority)
        exact_int(order.age)
        if order.purpose not in ("customer", "replenishment", "optional") or not order.shapes:
            raise ValueError("Invalid order purpose or missing run shape")
        if order.original:
            line, start, end = order.original
            exact_int(start)
            exact_int(end, start + 1, h + 1)
            if line not in lines:
                raise ValueError("Unknown original line")
        if order.protected and order.original is None:
            raise ValueError("Protected order lacks its interval")
        allocations = None
        for shape in order.shapes:
            if not shape or sum(lot.quantity for lot in shape) != order.quantity:
                raise ValueError("Run shape does not conserve the order")
            if len(shape) > 1 and not order.split_permitted:
                raise ValueError("Split is not authorized")
            shape_allocations = {}
            for lot in shape:
                if lot.id in lots:
                    raise ValueError("Duplicate lot identity")
                lots[lot.id] = (order, lot)
                exact_int(lot.quantity, 1)
                for key in (*lot.allowed_lines, *lot.economic_overrides, *lot.unverified_restart_lines, *lot.continuous_lines,
                            *lot.basic_nominal_lines):
                    if key not in lines:
                        raise ValueError("Unknown lot line")
                for restart in unique(lot.restarts, lambda row: row.line).values():
                    if (restart.line not in lines or restart.line in lot.unverified_restart_lines
                            or restart.line in lot.continuous_lines or restart.kind not in ("startup", "restart")):
                        raise ValueError("Conflicting restart scope")
                    check_profile(restart.profile)
                if set(lot.continuous_lines) & set(lot.unverified_restart_lines):
                    raise ValueError("Conflicting continuity scope")
                if set(lot.basic_nominal_lines) & (set(lot.continuous_lines) | set(lot.unverified_restart_lines)
                                                 | {restart.line for restart in lot.restarts}):
                    raise ValueError("Conflicting Basic forecast scope")
                unique(lot.resources, lambda row: row[0])
                for key, amount in lot.resources:
                    if key not in resources:
                        raise ValueError("Unknown secondary resource")
                    exact_int(amount, 1, resources[key].capacity + 1)
                unique(lot.allocations, lambda row: row[0])
                if sum(amount for _, amount in lot.allocations) > lot.quantity:
                    raise ValueError("Allocation exceeds physical run")
                for key, amount in lot.allocations:
                    exact_int(amount, 1)
                    if key not in demands or demands[key].product != order.product or order.purpose != "customer":
                        raise ValueError("Allocation lacks approved compatible demand")
                    shape_allocations[key] = shape_allocations.get(key, 0) + amount
                unique(lot.staging, lambda row: row[0])
                for key, amount in lot.staging:
                    if key not in pools:
                        raise ValueError("Unverified staging pool")
                    exact_int(amount)
            if allocations is None:
                allocations = shape_allocations
            if shape_allocations != allocations:
                raise ValueError("Allocation differs across permitted splits")
        for key, amount in allocations.items():
            total_allocations[key] += amount
    if any(amount > demands[key].quantity for key, amount in total_allocations.items()):
        raise ValueError("Allocations exceed remaining customer requirement")
    if (len(orders) + len(demands) + 1) * h >= LIMIT:
        raise ValueError("Unsafe objective scale")
    return lines, caps, orders, demands, pools, transitions, lots


def pinned(snapshot, order):
    return order.protected or bool(order.original and order.original[1] < snapshot.protection_until)


def scope(order, lot, line, caps):
    cap = caps.get((line, order.product))
    if cap is None or (lot.allowed_lines and line not in lot.allowed_lines):
        return None
    if lot.quantity % cap.increment or lot.quantity < cap.physical_minimum:
        return None
    if lot.quantity < cap.economic_minimum and line not in lot.economic_overrides:
        return None
    return cap


def placement_terms(order, lot, line, before, caps, transitions):
    """Resolve one directed edge. Physical evidence and metric eligibility come from the snapshot."""
    cap = scope(order, lot, line, caps)
    if cap is None or line in lot.unverified_restart_lines:
        return None
    restart = next((row for row in lot.restarts if row.line == line), None)
    change = transitions.get((line, before, order.configuration))
    base = change.profile if change else cap.basic
    nominal = base is not None and base.source == "basic" and line in lot.basic_nominal_lines
    if base is None or (restart is None and line not in lot.continuous_lines and not base.includes_restart and not nominal):
        return None
    profiles = [base]
    occupied = list(base.blocking)
    if restart and not base.includes_restart:
        profiles.append(restart.profile)
        offset = 0 if restart.parallel_verified else max((end for _, end in occupied), default=0)
        occupied.extend((left + offset, right + offset) for left, right in restart.profile.blocking)
    material = {}
    scrap = {}
    for profile in profiles:
        if profile.material is None:
            return None
        for key, pool, amount in profile.material:
            if key in material and material[key] != (pool, amount):
                return None
            material[key] = (pool, amount)
        for key, amount in profile.scrap or ():
            if key in scrap and scrap[key] != amount:
                return None
            scrap[key] = amount
    staging = dict(lot.staging)
    for pool, amount in material.values():
        staging[pool] = staging.get(pool, 0) + amount
    production = (lot.quantity * cap.rate_ticks + cap.rate_quantity - 1) // cap.rate_quantity
    envelope = max((end for _, end in occupied), default=0)
    waste = sum(scrap.values()) if all(profile.scrap is not None for profile in profiles) else None
    return envelope, production, length_union(occupied), waste, staging, tuple(
        (profile.source, profile.revision) for profile in profiles
    )
