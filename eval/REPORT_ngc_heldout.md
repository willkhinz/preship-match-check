# Held-out report: real NGC slab photos

**Data.** [Coins_NGC](https://universe.roboflow.com/vinayak-shanawad-j1grh/coins_ngc-dkotc) by Vinayak Shanawad on Roboflow Universe, licensed CC BY 4.0. The uploader's right to the photos has not been verified. The photos and labels are not redistributed here.

**Labels.** Read from each photo by two separate passes of a vision model (Gemini), with disagreements settled by another (Claude). They have not been checked by a person. As a separate check that uses no model, the cert and grade labels were compared with each slab's own barcode: 79 of the 93 agree, none disagree, and 14 had no barcode that decoded. Year, mint mark and denomination rest on the models alone.

**Split.** Slabs were assigned to development or test by a hash of grader and cert before the reader was changed. One test slab turned out to have a second photo on the development side (that photo's first-pass label was wrong), so it is excluded, leaving 93.

**What touched the test set.** The first run on 427 slabs, before any fix, approved 29.7% of correct orders and sent 70.3% to review, with 0 false matches among 2,562 wrong orders and 0 false alarms. Fixes were then made against development photos, with two exceptions: one test photo (a half dime read as a dime) informed a fix, and a check of barcode digits against labels covered all photos in aggregate. This test set is now used up; a further change needs new slabs to be measured honestly.

**Not covered.** NGC only. PCGS has not been tested on real slabs.

Rule version 2. Match/mismatch confidence threshold 0.85. 93 images read, 0 reader errors.

Real and synthetic results are never pooled. Synthetic labels are rendered in fonts and layouts the pipeline was developed against, so they flatter it; the real set is the number to quote, and it is small.

## Verdict on the correct order

Each image is checked against its own true order. `mismatch` here is a false alarm; `review` sends it to a person.

| group | n | match | review | false alarm | quality-gate flagged |
|---|---|---|---|---|---|
| roboflow-ngc | 93 | 79.6% | 20.4% | 0.0% | 8.6% |

## Seeded wrong orders (the headline)

Each image is checked against orders wrong by exactly one field: year +1, grade ±1, mint mark added/removed, two cert digits transposed, wrong denomination, wrong grader. **False match** (a wrong coin passes) is the costly error; target zero. With zero observed, the 95% upper bound on the per-slab false-match rate is about 3/slabs (rule of three), shown below. Under 30 slabs no bound is claimed.

| group | wrong orders | mismatch caught | sent to review | **false match** | false-match 95% upper bound |
|---|---|---|---|---|---|
| roboflow-ngc | 558 | 93.7% | 6.3% | **0** (0.0%) | < 3.2% (93 slabs) |

Caught + review + false match = 100%. A wrong order that lands in review still stops the box from being sealed as a match.

## Per-field reading accuracy

`exact`: the read value equals the truth, regardless of confidence. `confident & wrong`: wrong value at or above the match threshold, the dangerous kind.

### roboflow-ngc

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 100.0% (93/93) | 96.0–100.0% | 0 |
| cert | 94.6% (88/93) | 88.0–97.7% | 0 |
| grade | 98.9% (92/93) | 94.2–99.8% | 0 |
| year | 100.0% (93/93) | 96.0–100.0% | 0 |
| mintMark | 93.5% (87/93) | 86.6–97.0% | 0 |
| denomination | 96.8% (90/93) | 90.9–98.9% | 0 |


## Calibration (roboflow-ngc)

Every field read, bucketed by stated confidence. If calibration holds, accuracy rises with the bucket. The match threshold sits at 0.85.

| confidence | reads | accurate | 95% CI |
|---|---|---|---|
| 0.00–0.50 | 11 | 18.2% | 5.1–47.7% |
| 0.50–0.70 | 1 | 100.0% | 20.7–100.0% |
| 0.70–0.85 | 17 | 100.0% | 81.6–100.0% |
| 0.85–0.95 | 0 | n/a | n/a |
| 0.95–1.00 | 523 | 100.0% | 99.3–100.0% |


## Stratified results (real photos)

Real photos only: 93 labeled photos, not synthetic and not phone-degraded. Each table slices the same photos one way, so a photo appears once per table. A stratum under 30 photos is flagged: its percentages are indicative, not a claim.

### By grader

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| NGC | 93 | 79.6% | 70.3–86.5% | 20.4% | 0.0% | 558 | **0** | 0 |  |

### By grade band

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| circulated (AU/XF/other) | 9 | 88.9% | 56.5–98.0% | 11.1% | 0.0% | 54 | **0** | 0 | n<30: indicative only |
| MS 60-62 | 4 | 100.0% | 51.0–100.0% | 0.0% | 0.0% | 24 | **0** | 0 | n<30: indicative only |
| MS 63-64 | 23 | 82.6% | 62.9–93.0% | 17.4% | 0.0% | 138 | **0** | 0 | n<30: indicative only |
| MS 65-66 | 20 | 65.0% | 43.3–81.9% | 35.0% | 0.0% | 120 | **0** | 0 | n<30: indicative only |
| MS 67+ | 20 | 85.0% | 64.0–94.8% | 15.0% | 0.0% | 120 | **0** | 0 | n<30: indicative only |
| PF 65-67 | 6 | 83.3% | 43.6–97.0% | 16.7% | 0.0% | 36 | **0** | 0 | n<30: indicative only |
| PF 68+ | 11 | 72.7% | 43.4–90.3% | 27.3% | 0.0% | 66 | **0** | 0 | n<30: indicative only |

### By era

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| 1900-1964 | 46 | 82.6% | 69.3–90.9% | 17.4% | 0.0% | 276 | **0** | 0 |  |
| 1965+ | 29 | 72.4% | 54.3–85.3% | 27.6% | 0.0% | 174 | **0** | 0 | n<30: indicative only |
| pre-1900 | 18 | 83.3% | 60.8–94.2% | 16.7% | 0.0% | 108 | **0** | 0 | n<30: indicative only |

### By denomination

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| cent/nickel | 22 | 68.2% | 47.3–83.6% | 31.8% | 0.0% | 132 | **0** | 0 | n<30: indicative only |
| dollar | 35 | 88.6% | 74.0–95.5% | 11.4% | 0.0% | 210 | **0** | 0 |  |
| gold | 2 | 100.0% | 34.2–100.0% | 0.0% | 0.0% | 12 | **0** | 0 | n<30: indicative only |
| half/quarter/dime | 34 | 76.5% | 60.0–87.6% | 23.5% | 0.0% | 204 | **0** | 0 |  |

### By mint mark

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| has mint mark | 58 | 70.7% | 58.0–80.8% | 29.3% | 0.0% | 348 | **0** | 0 |  |
| none | 35 | 94.3% | 81.4–98.4% | 5.7% | 0.0% | 210 | **0** | 0 |  |

### By resolution

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| <600 px | 4 | 75.0% | 30.1–95.4% | 25.0% | 0.0% | 24 | **0** | 0 | n<30: indicative only |
| 1200-1799 px | 30 | 80.0% | 62.7–90.5% | 20.0% | 0.0% | 180 | **0** | 0 |  |
| 600-1199 px | 59 | 79.7% | 67.7–88.0% | 20.3% | 0.0% | 354 | **0** | 0 |  |


## Latency

Reader only (no network model call yet): p50 2043 ms, p95 3485 ms over 93 images. Model cost per scan: n/a (model reader not enabled in this run).
