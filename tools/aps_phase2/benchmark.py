"""Reproducible isolated benchmark. Run with python -B -m tools.aps_phase2.benchmark."""

import json
import platform

from .fixtures import generated, reference
from .solver import Settings, solve


def memory():
    """Peak working set from the current Windows process, in bytes."""
    if platform.system() == "Windows":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD),
                        *((name, ctypes.c_size_t) for name in ("peak", "working", "pp", "p", "np",
                                                              "now_np", "page", "peak_page"))]

        values = Counters()
        values.cb = ctypes.sizeof(values)
        kernel = ctypes.windll.kernel32
        kernel.GetCurrentProcess.restype = wintypes.HANDLE
        kernel.K32GetProcessMemoryInfo.argtypes = (wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD)
        kernel.K32GetProcessMemoryInfo.restype = wintypes.BOOL
        if kernel.K32GetProcessMemoryInfo(kernel.GetCurrentProcess(), ctypes.byref(values), values.cb):
            return values.peak
    return None


CASES = {
    "reference": (reference, 2),
    "small": (lambda: generated(8, 3, .70, 42, seed=17), 2),
    "medium": (lambda: generated(18, 4, .55, 68, split_every=5, seed=17), 3),
    "large": (lambda: generated(36, 7, .80, 108, split_every=4, family_count=6, seed=17), 4),
}


def measure(name, warm, budget=None):
    create, seconds = CASES[name]
    snapshot = create()
    outcome = solve(snapshot, Settings(seconds=seconds if budget is None else budget, warm_start=warm))
    return {"case": name, "snapshot": snapshot.revision, "fingerprint": outcome["snapshot"],
            "orders": len(snapshot.orders), "lines": len(snapshot.lines), "horizon": snapshot.horizon,
            "capabilities": len(snapshot.capabilities), "transitions": len(snapshot.transitions),
            "split_orders": sum(order.split_permitted for order in snapshot.orders),
            "python": platform.python_version(), "platform": platform.platform(), "engine": outcome["engine"],
            "seconds": outcome["elapsed_seconds"], "baseline_seconds": outcome["baseline_seconds"],
            "search_seconds": outcome["search_seconds"], "process_peak_bytes": memory(),
            "timing_seconds":outcome["timing_seconds"],
            "status": outcome["status"], "reason": outcome["reason"], "settings": outcome["settings"],
            "stats": outcome["stats"], "last_stage": outcome["stages"][-1] if outcome["stages"] else None,
            "baseline": outcome["baseline"]["score"] if outcome["baseline"] else None,
            "optimized": outcome["optimized"]["score"] if outcome["optimized"] else None}


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    parser.add_argument("--cold", action="store_true")
    parser.add_argument("--seconds", type=float)
    args = parser.parse_args()
    print(json.dumps(measure(args.case, not args.cold, args.seconds)))
