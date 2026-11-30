# Phase 1C independent calculations and verification fixtures

## Selected-pilot policy sensitivity check

The proposed pilot values are in the [qualification proposal](aps-phase-1c-qualification-policy-proposal.md). Independently verify the sample counts by finding the first sample size of at least two for which the two-sided 95% Student-t half-width is within the candidate budget. Apply the proposed training floor after finding that mathematical minimum. Verify lower coverage by solving the one-sided binomial tail equation. Both calculations use the Python standard library independently of the application estimator.

```python
from functools import cache
from math import comb, exp, lgamma, pi, sqrt

def bisect(function, target, high):
    low = 0.0
    for _ in range(45):
        guess = (low + high) / 2
        if function(guess) < target:
            low = guess
        else:
            high = guess
    return (low + high) / 2

@cache
def critical_t(df):
    normalizer = exp(lgamma((df + 1)/2) - lgamma(df/2)) / sqrt(df * pi)
    def cdf(x):
        step = x / 512
        weights = (1 if i in (0, 512) else 4 if i % 2 else 2 for i in range(513))
        density = ((1 + (i * step)**2 / df)**(-(df + 1)/2) for i in range(513))
        return 0.5 + step * normalizer / 3 * sum(w * v for w, v in zip(weights, density))
    return bisect(cdf, .975, 32)

def sample_count(sd, budget):
    return next(n for n in range(2, 1000) if critical_t(n - 1) * sd / sqrt(n) <= budget)

def exact_lower(covered, n, alpha):
    def upper_tail(p):
        return sum(comb(n, k) * p**k * (1 - p)**(n - k) for k in range(covered, n + 1))
    return bisect(upper_tail, alpha, 1)

assert [sample_count(s, 60) for s in (90, 150, 240)] == [12, 27, 64]
assert [sample_count(s, .20) for s in (.30, .60, 1.0)] == [12, 38, 99]
assert [round(exact_lower(k, 20, .10), 6) for k in (18, 19, 20)] == [.755235, .819039, .891251]
```

**29 November 2026 · Independent reference and software comparison.** The reproducible reference below was run separately from Factory Lean using Python 3.12, NumPy 2.3.5 and SciPy 1.17.1 in a temporary analysis dependency directory. The application now uses pinned `cephes@3.3.4` quantiles. Its focused fixture checks the unrounded reference interval endpoints against `1e-9` minutes. See [C04/C05](aps-phase-1c-changeover-standards.md#fl-mm-aps1c-04--statistical-estimation) and [REF-STAT-001](scientific-reference-register.md#ref-stat-001-sections).

## Reference sample

`[45, 47, 49, 51, 53]` minutes. `n=5`, mean and median `49` min, squared deviations sum `40 min²`, sample variance `10 min²`, SD `√10≈3.162277660168 min`, MAD `2 min`, SE `1.414213562373 min`. Student-t has 4 degrees of freedom and `t(0.975)=2.776445105198`.

| Result | Verified endpoints in minutes |
| --- | --- |
| 95% Student-t CI for the mean | 45.073513677045 to 52.926486322955 |
| 95% PI for one comparable independent future setup | 39.382112026743 to 58.617887973257 |

```python
import math
import numpy as np
from scipy import stats

x = np.array([45, 47, 49, 51, 53], dtype=float)
n = x.size
mean = x.mean()
s = x.std(ddof=1)
t95 = stats.t.ppf(.975, n - 1)
se = s / math.sqrt(n)
future_scale = s * math.sqrt(1 + 1/n)
ci = stats.t.interval(.95, n - 1, loc=mean, scale=se)
pi = stats.t.interval(.95, n - 1, loc=mean, scale=future_scale)
assert (n, mean, np.median(x), stats.median_abs_deviation(x, scale=1)) == (5, 49, 49, 2)
assert math.isclose(x.var(ddof=1), 10, rel_tol=0, abs_tol=1e-12)
assert np.allclose(ci, (mean - t95*se, mean + t95*se), rtol=0, atol=1e-9)
assert np.allclose(pi, (mean - t95*future_scale, mean + t95*future_scale), rtol=0, atol=1e-9)
assert np.allclose(ci, (45.073513677045, 52.926486322955), rtol=0, atol=1e-9)
assert np.allclose(pi, (39.382112026743, 58.617887973257), rtol=0, atol=1e-9)
assert np.allclose(stats.t.cdf((np.array(pi) - mean)/future_scale, n - 1),
                   [.025, .975], rtol=0, atol=1e-10)
```

For scale only, holding the pilot SD at `√10` and the mean CI at illustrative 95%, searching for the smallest mathematical `n` under C05 yields 5 with a hypothetical 5 min half-width budget and 41 with 1 min. Neither is a qualification count. The 5-point sample is not operational validation. At hypothetical `α_c=.05`, even 10 of 10 valid covered holdout runs give only a .7411 one-sided exact lower bound for a common coverage probability. If the owner required .90 at that risk, 29 of 29 independent eligible covered runs would reach .9019. This demonstrates why an approved error/coverage budget and independent later evidence matter. It does not set factory thresholds.

## Fixtures for design and later software verification

The arithmetic and expected results are independently specified. Apart from the stated statistical reference checks, these fixtures are design test cases and have not been executed against a Factory Lean resolver.

| Fixture | Inputs and expected result | Model |
| --- | --- | --- |
| Empty and singleton | `[]` yields unknown, not zero. `[49]` yields mean and median 49, MAD 0, and no variance, CI, PI or adoption. | 04/05 |
| Identical and rounded | `[49,49,49]` yields variance 0 and MAD 0, with no claim of certainty. Quantized or uncalibrated evidence goes to precision review. | 04/05 |
| Verified zero vs unknown | `[0,0,0]` yields observed mean 0 and no relative precision or automatic adoption based on a degenerate sample. Blank values stay unknown. An independently verified same-state continuous sequence can use an explicitly approved no-change result. | 01/04/05 |
| Extremes | `[45,47,49,51,200]` yields mean 78.4, median 49 and MAD 2. Investigate the 200 min event and preserve it. No automatic exclusion. | 04/05 |
| Missing/invalid and duplicate | A missing end, negative mass or unmatched units is ineligible for that metric. Two reads with the same physical component or occurrence revision count once. A correction supersedes the earlier effective revision and invalidates dependent estimates. | 02/03/05 |
| Non-normal, clustered or changed | A reproducible zero-inflated regime, successive runs from one correlated campaign, or a tooling change with a new level keeps the affected model unqualified. Retain descriptive summaries and segment changed conditions. A diagnostic with low power cannot clear the gate. | 04/05/07 |
| Chronology and adverse validation | Train on earlier complete campaign blocks. Freeze before later complete blocks. For fixture predictions 45 and 51 and later actuals 49 and 52, MAE is 2.5 min. A 50 min comparator yields MAE 1.5 min. Policy must assess the material error and separate later interval coverage. Reusing train records in holdout fails. | 05 |
| Direction and eligibility | Approved time A→B 20 min, B→A 35 min in context L1. Incompatible L2 yields ineligible. Unknown predecessor yields unresolved. Verified continuous A→A may be explicitly zero while A→A after an unsupported process-state change remains unknown. | 01 |
| Combined rule and specificity | A 24 min approved combined purge/tool change replaces 10 and 18 min components. One uncovered 6 min inspection remains, yielding 30 min in a sequential fixture. Duplicate purge obligation counts once. Incomparable applicable rules with different effects yield conflict. A time-only combined rule changes no scrap. | 01/02/03 |
| Interval and resource schedule | Actual blocking intervals `[0,10),[7,14),[13,18)` have union 18 min, not 22. Future 10 min purge and 8 min tooling can overlap on distinct approved resources, followed by 5 min verification, yielding 15 min hold. With one shared worker, the same activities require 23 min if run continuously. Missing mandatory readiness mark produces unverified. | 02 |
| Mass conservation and independent metrics | Physical total 8 kg includes 3 kg attributable to changeover and 2 kg to startup, with 3 kg unclassified. Duplicate 3 kg source contributes once. Classification beyond 8 kg fails. Confirmed time with missing scrap still has known time and unknown scrap. | 02/03 |
| Disabled learning-only and fallback | With enable off, use existing 25 min baseline and continue qualified learning. With enable on and fully usable 18 min advanced time, display 18 min only. If advanced time covers only part of an unpartitioned 25 min baseline, keep the baseline and show limits. Missing mandatory verification prevents a feasibility claim. | 05/06 |
| Partial coverage and notification | Review set has three applicable contexts, two qualified time contexts and one qualified scrap context. Show 2/3 and 1/3. Audit excluded impossible pairs separately. An empty review set yields unavailable. Readiness can suggest activation but does not change the factory setting. | 05/06 |
| Automatic opt-in and replay | A qualified candidate remains advisory-only and cannot apply with planning influence off or absent automatic opt-in. With both explicitly enabled, the same evidence/context/policy key produces a single version and no approved schedule edit. | 07 |
| Expiry, rollback and reproducibility | After expiry, stale estimate leaves active advisory use while its earlier plan read retains the original version. Authorized rollback can reinstate an eligible version or fallback as a new audit event. Repeated reads of the original plan reproduce its original version. | 06/07 |
| Formal standard protection | Explicit 22 min standard retains priority over a qualified 18 min advisory estimate. Stale/ambiguous formal standard requires review before it can be replaced or withdrawn. | 01/07 |

The 18 min observed union fixture describes attributable occupancy, while the parallel and serial template cases describe modeled readiness under different capacity. Future software tests must preserve that distinction. Operating validation needs real, independent comparable transitions and signed measurement boundaries, with no fabricated history.
