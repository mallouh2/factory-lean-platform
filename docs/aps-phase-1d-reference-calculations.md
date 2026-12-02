# APS Phase 1D — Independent reference calculations

**Proposed model version 0.1 · Synthetic reference cases · 30 November 2026.** These cases verify the documented equations. They establish neither software behavior nor operating parameters. The calculations were reproduced in a standalone Node process without importing Factory Lean models or using database records. Interval math used integer endpoints and a partition at each boundary. Physical mass used integer grams for this fixture. Student-t was independently integrated numerically and the binomial tail inverted by bisection. Display rounding is for readability.

## 01. Physical milestones and time

Relative to a confirmed onset at 0 s, the craft record contains overlapping heat and purge work and a documented 60 s wait. The first conforming output occurs at 330.125 s and stable production at 420.125 s.

| Evidence | Interval in seconds |
| --- | --- |
| Approved warm-up | [0, 180.125) |
| Purge | [120, 240.250) |
| Confirmed wait | [240.250, 300.250) |
| Active ramp | [300.250, 420.125) |

Elapsed-to-stable is **420.125 s**. Active restart occupancy is the union of [0, 240.250) and [300.250, 420.125), totaling **360.125 s**. The source confirms no output until the first good point and exclusive line blockage throughout that prefix, including the wait, giving **330.125 s blocked** and **90.000 s of subsequent productive ramp**. The 60 s wait remains a separate cause. A recorder who only knows first good and stable times cannot infer the blocked interval. If the attempt explicitly aborts before stable evidence exists, record the abort and observed intervals without a successful elapsed-to-stable value.

## 02. Scrap mass conservation

An existing posting contains **5.750 kg**. Four distinct, reviewed portions are 1.250 kg startup, 1.125 kg combined changeover/restart, 2.000 kg separately weighed restart and 0.500 kg regular. Using grams gives `5750 − (1250 + 1125 + 2000 + 500) = 875`, or **0.875 kg unclassified**. If a Downtime actual references the 2.000 kg weigh ticket, keep it as another reference to that portion. Adding it as additional mass would produce 6.875 kg and fail conservation. Even an attempted duplicate below the posting ceiling must fail the physical-identity check. A separate reviewed zero is an observation; missing weights remain unknown. Return exactly the same accounting total on retry.

When a correction reduces the effective posting to **4.500 kg**, the existing 4.875 kg classified exceeds it by **0.375 kg**. Withhold advice and raise an evidence review. Preserve the former version and its historical associations.

## 03. Context, equipment configuration and elapsed stop time

Suppose the applicable line's verified warm-state condition and exact recipe/tooling revision match an Engineering rule specifying **300 s** to stable production. A 45-minute preceding stop is recorded as context. It does not by itself determine warm or cold state. In an independently verified cold context, illustrative observed durations `420, 480, 540` s yield `1440/3 = 480 s` as a **descriptive candidate**. A revised heating configuration, unknown state or incompatible recipe blocks reuse until scope is verified. A new time category has no automatic scrap value. Moving the boundary in an approved local time band can change which standard applies, so check both sides, uncertain measurements and the less segmented comparator before qualifying a model.

## 04. Shared resource occupancy

Restart tasks occupy [0, 12) min and an approved partially parallel changeover batch occupies [5, 14) min, with prerequisite completion at minute 5 and separate resources during the overlap. Shared line blocking totals `12 + 9 − 7 = 14 min`. Strict serial execution occupies **21 min** if no idle interval is needed. If both tasks require the same unit-capacity technician throughout the overlap, reject the 14-minute proposal and retain the serial alternative until an authorized schedule can satisfy the conflict. Compared to a known 8-minute Basic allowance covering those exact activities and boundaries, the confirmed 14-minute scenario adds **6 min** to the proposal. Adding 14 minutes to the existing 8 would duplicate covered activities. Unknown allowance coverage leaves Basic Planning intact.

## 05. Capacity and intended-production exposure

The intended window is [0, 60) min with a constant 120 good m/h reference. Verified no-output intervals are Maintenance [−5, 10), required restart work [8, 22) and changeover [14, 22). The union within the window is **22 min**, equivalent to 44 reference meters. From minute 22 through 28 the good ramp rate is 72 m/h. The remaining 32 min run at 120 good m/h.

`Q = 72 × 6/60 + 120 × 32/60 = 7.2 + 64 = 71.2 m`.

The **48.8 m model deficit** versus the 120 m reference contains 44 m of overlap-blocked opportunity and 4.8 m of ramp deficit. It remains a comparison on the stated rates, separate from recorded output. The first five Maintenance minutes sit outside intended production. If planned Maintenance removes minutes 0–10 from eligible exposure for an unplanned loss analysis, exclude that period before applying the existing cause and recovery rules. Never label the full deficit a fault, add planned and unplanned overlaps twice, or subtract the same scrap from good output a second time. With otherwise identical exposure a one-minute shift in the normal-output boundary changes the no-output comparison by 2 m at this rate, and a one-minute shift replacing ramp output changes it by 1.2 m.

## 06. Independent estimation and holdout qualification

Illustrative training pairs use seconds `[240, 270, 300, 330, 360]` and exact kg `[0.80, 1.00, 1.20, 1.40, 1.60]`. Assume independent comparable observations for the numerical illustration. The t critical value for df 4 at 0.975 is **2.7764451052**. The independent check integrated the df 4 density `(3/8)(1+x²/4)^(−5/2)` from zero using composite Simpson quadrature and bisected its CDF. With a two-sided 95% illustration:

| Metric | Mean | Sample SD | Mean interval | Individual prediction interval |
| --- | ---: | ---: | --- | --- |
| Time | 300 s | 47.434165 s | [241.102705, 358.897295] s | [155.731680, 444.268320] s |
| Scrap | 1.20 kg | 0.316228 kg | [0.807351, 1.592649] kg | [0.238211, 2.161789] kg |

For later time observations `[280, 325, 390, 455, 310]`, the mean forecast has **60 s MAE** and a frozen 330 s baseline has **52 s**. Under an illustrative no-deterioration check this time model fails by 8 s. Four of five observations are covered. Solving `5·p⁴·(1−p)+p⁵=0.10` gives the **90% one-sided exact lower bound of 41.610963%** under independent comparable binomial trials. The small series is arithmetic evidence only. Without independent later scrap observations, scrap prediction remains unqualified even though its mean and interval can be computed. Reusing observations from the same physical attempt across training and holdout would invalidate the comparison.

**Reference invariants.** A continuous order/shift transition creates zero events. An open or aborted event cannot count as a completed stabilization. Amounts cannot exceed the authoritative corrected physical mass. Shared resource time is conserved independently of cause labels. A cohort keeps time and scrap eligibility separate. Approved schedules and physical transactions remain outside these calculations.
