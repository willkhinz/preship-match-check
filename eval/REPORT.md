# Eval report

Rule version 2. Match/mismatch confidence threshold 0.85. 616 images read, 0 reader errors.

Real and synthetic results are never pooled. Synthetic labels are rendered in fonts and layouts the pipeline was developed against, so they flatter it; the real set is the number to quote, and it is small.

## Verdict on the correct order

Each image is checked against its own true order. `mismatch` here is a false alarm; `review` sends it to a person.

| group | n | match | review | false alarm | quality-gate flagged |
|---|---|---|---|---|---|
| commons | 3 | 100.0% | 0.0% | 0.0% | 0.0% |
| commons/real | 3 | 100.0% | 0.0% | 0.0% | 0.0% |
| synthetic | 600 | 64.0% | 36.0% | 0.0% | 17.5% |
| synthetic/clean | 150 | 97.3% | 2.7% | 0.0% | 4.7% |
| synthetic/easy | 150 | 80.0% | 20.0% | 0.0% | 0.0% |
| synthetic/hard | 150 | 12.0% | 88.0% | 0.0% | 34.0% |
| synthetic/medium | 150 | 66.7% | 33.3% | 0.0% | 31.3% |

## Seeded wrong orders (the headline)

Each image is checked against orders wrong by exactly one field: year +1, grade ±1, mint mark added/removed, two cert digits transposed, wrong denomination, wrong grader. **False match** (a wrong coin passes) is the costly error; target zero. With zero observed, the 95% upper bound on the per-slab false-match rate is about 3/slabs (rule of three), shown below. Under 30 slabs no bound is claimed.

| group | wrong orders | mismatch caught | sent to review | **false match** | false-match 95% upper bound |
|---|---|---|---|---|---|
| commons | 18 | 100.0% | 0.0% | **0** (0.0%) | none (3 slabs) |
| commons/real | 18 | 100.0% | 0.0% | **0** (0.0%) | none (3 slabs) |
| synthetic | 3600 | 80.9% | 19.1% | **0** (0.0%) | < 0.5% (600 slabs) |
| synthetic/clean | 900 | 99.3% | 0.7% | **0** (0.0%) | < 2.0% (150 slabs) |
| synthetic/easy | 900 | 96.0% | 4.0% | **0** (0.0%) | < 2.0% (150 slabs) |
| synthetic/hard | 900 | 37.3% | 62.7% | **0** (0.0%) | < 2.0% (150 slabs) |
| synthetic/medium | 900 | 90.8% | 9.2% | **0** (0.0%) | < 2.0% (150 slabs) |

Caught + review + false match = 100%. A wrong order that lands in review still stops the box from being sealed as a match.

## Per-field reading accuracy

`exact`: the read value equals the truth, regardless of confidence. `confident & wrong`: wrong value at or above the match threshold, the dangerous kind.

### commons

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 100.0% (3/3) | 43.8–100.0% | 0 |
| cert | 100.0% (3/3) | 43.8–100.0% | 0 |
| grade | 100.0% (3/3) | 43.8–100.0% | 0 |
| year | 100.0% (3/3) | 43.8–100.0% | 0 |
| mintMark | 100.0% (3/3) | 43.8–100.0% | 0 |
| denomination | 100.0% (3/3) | 43.8–100.0% | 0 |

### commons/real

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 100.0% (3/3) | 43.8–100.0% | 0 |
| cert | 100.0% (3/3) | 43.8–100.0% | 0 |
| grade | 100.0% (3/3) | 43.8–100.0% | 0 |
| year | 100.0% (3/3) | 43.8–100.0% | 0 |
| mintMark | 100.0% (3/3) | 43.8–100.0% | 0 |
| denomination | 100.0% (3/3) | 43.8–100.0% | 0 |

### synthetic

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 98.0% (588/600) | 96.5–98.9% | 0 |
| cert | 91.7% (550/600) | 89.2–93.6% | 0 |
| grade | 98.0% (588/600) | 96.5–98.9% | 0 |
| year | 95.8% (575/600) | 93.9–97.2% | 0 |
| mintMark | 92.0% (552/600) | 89.6–93.9% | 0 |
| denomination | 91.7% (550/600) | 89.2–93.6% | 0 |

### synthetic/clean

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 100.0% (150/150) | 97.5–100.0% | 0 |
| cert | 99.3% (149/150) | 96.3–99.9% | 0 |
| grade | 100.0% (150/150) | 97.5–100.0% | 0 |
| year | 98.7% (148/150) | 95.3–99.6% | 0 |
| mintMark | 98.7% (148/150) | 95.3–99.6% | 0 |
| denomination | 100.0% (150/150) | 97.5–100.0% | 0 |

### synthetic/easy

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 100.0% (150/150) | 97.5–100.0% | 0 |
| cert | 100.0% (150/150) | 97.5–100.0% | 0 |
| grade | 100.0% (150/150) | 97.5–100.0% | 0 |
| year | 98.0% (147/150) | 94.3–99.3% | 0 |
| mintMark | 98.0% (147/150) | 94.3–99.3% | 0 |
| denomination | 100.0% (150/150) | 97.5–100.0% | 0 |

### synthetic/hard

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 92.0% (138/150) | 86.5–95.4% | 0 |
| cert | 73.3% (110/150) | 65.7–79.8% | 0 |
| grade | 92.0% (138/150) | 86.5–95.4% | 0 |
| year | 90.0% (135/150) | 84.2–93.8% | 0 |
| mintMark | 78.0% (117/150) | 70.7–83.9% | 0 |
| denomination | 69.3% (104/150) | 61.5–76.2% | 0 |

### synthetic/medium

| field | exact | 95% CI | confident & wrong |
|---|---|---|---|
| grader | 100.0% (150/150) | 97.5–100.0% | 0 |
| cert | 94.0% (141/150) | 89.0–96.8% | 0 |
| grade | 100.0% (150/150) | 97.5–100.0% | 0 |
| year | 96.7% (145/150) | 92.4–98.6% | 0 |
| mintMark | 93.3% (140/150) | 88.2–96.3% | 0 |
| denomination | 97.3% (146/150) | 93.3–99.0% | 0 |

## Calibration (commons)

Every field read, bucketed by stated confidence. If calibration holds, accuracy rises with the bucket. The match threshold sits at 0.85.

| confidence | reads | accurate | 95% CI |
|---|---|---|---|
| 0.00–0.50 | 0 | n/a | n/a |
| 0.50–0.70 | 0 | n/a | n/a |
| 0.70–0.85 | 0 | n/a | n/a |
| 0.85–0.95 | 0 | n/a | n/a |
| 0.95–1.00 | 18 | 100.0% | 82.4–100.0% |

## Calibration (synthetic)

Every field read, bucketed by stated confidence. If calibration holds, accuracy rises with the bucket. The match threshold sits at 0.85.

| confidence | reads | accurate | 95% CI |
|---|---|---|---|
| 0.00–0.50 | 79 | 6.3% | 2.7–14.0% |
| 0.50–0.70 | 10 | 70.0% | 39.7–89.2% |
| 0.70–0.85 | 486 | 98.8% | 97.3–99.4% |
| 0.85–0.95 | 10 | 100.0% | 72.2–100.0% |
| 0.95–1.00 | 2901 | 100.0% | 99.9–100.0% |

## Negative cases (no readable label)

Photos with no usable PCGS/NGC grade label (back of a holder, a bare coin, a non-standard holder, a promotional sample label). Each lists the fields that must NOT reach match confidence; passing means none do.

| file | fields at/above threshold | passed |
|---|---|---|
| 2015_American_Silver_Eagle_.999_Fine_Silver_Dollar_by_NGC.jpg | none | yes |
| 1904_Barber_Half_PCGS_CAC_AU50_Obverse.png | none | yes |
| 1904_Barber_Half_PCGS_CAC_AU50_Reverse.png | none | yes |
| A_Graded_American_Silver_Eagle.jpg | none | yes |
| A_little_collection_of_precious_coins_coin_slab_fountain_pen_and_silver_box_photographed_in_West_Bengal_India_December_24_2023.jpg | none | yes |
| 1880_S_Morgan_dollar_from_the_Redfield_Hoard_slabbed_in_a_red_Paramount_holder.jpg | none | yes |
| 1873-CC-Without-Arrows-Dime-PCGS-MS-65-Rarest-CC-Coin-The-Confident-Carson-City-Coin-Collector.jpg | none | yes |
| 1873-CC-Without-Arrows-Dime-PCGS-MS-65-Rarest-CC-Coin-The-Confident-Carson-City-Coin-Collector.png | none | yes |
| 1873-CC_Without_Arrows_Dime_PCGS_MS-65_Unique_CC_Coin.png | none | yes |
| 1879S_Morgan_Dollar_NGC_MS67plus_Obverse.png | none | yes |
| 1879S_Morgan_Dollar_NGC_MS67plus_Reverse.png | none | yes |
| A_silver_proof_state_quarter_of_USA_graded_by_ICG_Independent_Coin_Grading_.jpg | none | yes |
| CoinHolder.JPG | none | yes |

13/13 negatives passed.

## Stratified results (real photos)

Real photos only: 3 labeled photos, not synthetic and not phone-degraded. Each table slices the same photos one way, so a photo appears once per table. A stratum under 30 photos is flagged: its percentages are indicative, not a claim.

**Policy.** Tune rules and thresholds on `split = dev` only. Quote the `test` split. The split is a hash of grader+cert, so one slab never lands in both. Until a rule change has been made without looking at `test`, no number below is a held-out result.

### By grader

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| NGC | 3 | 100.0% | 43.8–100.0% | 0.0% | 0.0% | 18 | **0** | 0 | n<30: indicative only |

### By grade band

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| MS 63-64 | 3 | 100.0% | 43.8–100.0% | 0.0% | 0.0% | 18 | **0** | 0 | n<30: indicative only |

### By era

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| 1900-1964 | 2 | 100.0% | 34.2–100.0% | 0.0% | 0.0% | 12 | **0** | 0 | n<30: indicative only |
| pre-1900 | 1 | 100.0% | 20.7–100.0% | 0.0% | 0.0% | 6 | **0** | 0 | n<30: indicative only |

### By denomination

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| dollar | 3 | 100.0% | 43.8–100.0% | 0.0% | 0.0% | 18 | **0** | 0 | n<30: indicative only |

### By mint mark

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| has mint mark | 2 | 100.0% | 34.2–100.0% | 0.0% | 0.0% | 12 | **0** | 0 | n<30: indicative only |
| none | 1 | 100.0% | 20.7–100.0% | 0.0% | 0.0% | 6 | **0** | 0 | n<30: indicative only |

### By resolution

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| 1200-1799 px | 1 | 100.0% | 20.7–100.0% | 0.0% | 0.0% | 6 | **0** | 0 | n<30: indicative only |
| 1800+ px | 2 | 100.0% | 34.2–100.0% | 0.0% | 0.0% | 12 | **0** | 0 | n<30: indicative only |

### By split

| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |
|---|---|---|---|---|---|---|---|---|---|
| dev | 3 | 100.0% | 43.8–100.0% | 0.0% | 0.0% | 18 | **0** | 0 | n<30: indicative only |


## Latency

Reader only (no network model call yet): p50 1465 ms, p95 2571 ms over 616 images. Model cost per scan: n/a (model reader not enabled in this run).
