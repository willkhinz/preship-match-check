# Pre-Ship Match Check

Catches a mismatch between a graded coin and its sell order **before the seller ships it**, and confirms the match again when the package arrives.

A seller photographs the slab (front, back, label). The label is read two independent ways and compared, field by field, with the order. Mismatches are flagged before the box is sealed. A match seals an evidence packet (photos, readings, verdict, hashes) and prints a packing slip with a QR code. Intake staff scan the QR, photograph the coin on arrival, and see both sets of photos side by side.

> Demo with fake accounts and public or synthetic photos. Not affiliated with any grading service or marketplace.

![A wrong coin is flagged field by field before it can be sealed](media/mismatch.jpg)

| Unsure reading goes to a person | Sealed packing slip | Re-checked on arrival |
|---|---|---|
| ![Review verdict](media/review.jpg) | ![Packing slip with QR code](media/packing-slip.jpg) | ![Intake comparison](media/intake.jpg) |

Coin photos in the screenshots: Bruxton, Wikimedia Commons (public domain / CC0). The review example uses a simulated phone photo.

## What this does and does not prove

- **It catches honest mix-ups before shipping** (wrong coin picked, wrong cert typed, grade misread).
- **It does not prove the coin photographed is the coin shipped.** A dishonest seller can photograph slab A and ship slab B. The arrival re-read at intake is what catches that. The sealed packet proves the record was not altered *after* sealing, not that it was truthful at sealing.
- It reads the **label**. It does not authenticate the coin or detect counterfeits.

## Quick start

macOS, Node 24, Python 3.11+.

```bash
brew install node pnpm python tesseract zbar postgresql@16
python3 -m venv worker/.venv && worker/.venv/bin/pip install -e "worker[dev]"
for d in db matcher web; do pnpm --dir $d install; done

scripts/dev.sh                # Postgres, migrations, demo data, web app, vision worker, matcher worker
open http://localhost:3000    # sign in as a demo seller (ava.seller) or intake (iris.intake)
node scripts/smoke.mjs        # in a second terminal: 28 end-to-end checks against the running stack
pnpm test                     # matcher, database and reader tests
pnpm synth && pnpm eval       # make the synthetic labels, then write eval/REPORT.md
```

The first run of the Apple Vision reader takes about 25 s to warm up.

## How it works

```
browser --PUT photos--> signed upload URL (local disk; S3/R2 in production)
   |                                          |
   +-- POST /complete: server hashes originals, stores GPS-stripped derivatives, queues 'read'
                                              |
 Python worker (claims 'read' with SKIP LOCKED)
   barcode + Tesseract (4-5 image variants) + Apple Vision  ->  reconcile  ->  extraction row
                                              |
 TypeScript matcher worker (claims 'match')   v
   plain versioned rules, field by field  ->  verdict row  ->  order draft -> checked
                                              |
 seller seals: ONE transaction, row lock, one packet per order  ->  QR + packing slip
 intake scans QR -> receives -> photographs arrival -> same pipeline -> human decision with a reason
```

- **Two independent readers, never a vote of one.** Several Tesseract variants share one engine and its failure modes, so their agreement is capped below "certain" (0.90). Only an independent reader (the barcode for the cert, Apple Vision for everything) lifts a field to 0.97+, and an independent *disagreement* drops it to 0.40 (review). Disagreement is never resolved by picking a winner.
- **An order does not have to name a cert.** Many sales are of a coin and grade, not one particular slab. Leave the cert blank and the one read before shipping is recorded in the sealed packet; intake then checks the arriving slab against that record, so swapping in another slab of the same coin and grade is a mismatch.
- **The matcher is rules, not a model** ([matcher/src/matcher.ts](matcher/src/matcher.ts)): any confident disagreement is a mismatch, any unread or low-confidence field is a review, otherwise a match. Every verdict stores the rule version and per-field reasons.
- **Database enforces what must hold** ([db/migrations/0001_init.sql](db/migrations/0001_init.sql)): forward-only order status (trigger), append-only audit/readings/verdicts/photos/packets (trigger), one sealed packet per order (unique index), row-level security on orders, server-computed photo hashes.
- **Sealing** ([db/src/seal.ts](db/src/seal.ts)): `SELECT … FOR UPDATE`, mismatch refused, canonical-JSON manifest hashed with SHA-256, random QR token. A test fires six concurrent seals at one order and exactly one wins.

## Results

Each photo is checked against its own true order, then against six orders that are each wrong in exactly one field (year, grade, mint mark, cert digits, denomination, grader). A **false match** is a wrong order approved. Real and synthetic photos are **never pooled**.

| | slabs | correct order approved | sent to review | wrong orders caught as mismatch | false match |
|---|---|---|---|---|---|
| **Real NGC slabs, held out** | 93 | 79.6% | 20.4% | 93.7% (rest to review) | **0** of 558 |
| Synthetic, clean | 150 | 97.3% | 2.7% | 99.3% | **0** of 900 |
| Synthetic, easy | 150 | 80.0% | 20.0% | 96.0% | **0** of 900 |
| Synthetic, medium | 150 | 66.7% | 33.3% | 90.8% | **0** of 900 |
| Synthetic, hard (heavy blur, glare, tilt, low light) | 150 | 12.0% | 88.0% | 37.3% | **0** of 900 |

No correct order was ever called a mismatch. With zero false matches on 93 slabs, the 95% upper bound on the per-slab false-match rate is about 3.2%; this is not a claim of zero.

On the held-out slabs, fields read exactly right: grader 100%, year 100%, grade 98.9%, denomination 96.8%, cert 94.6%, mint mark 93.5%. No wrong value was read with enough confidence to pass the matcher.

Full reports: [held-out real slabs](eval/REPORT_ngc_heldout.md) and [synthetic and Commons](eval/REPORT.md).

### How the real number was earned

The first run on real photos (427 slabs) approved only **29.7%** of correct orders. It was safe, with no false matches, but not useful: the reader had been built from three real labels and synthetic ones. Real labels showed longer barcode layouts, series names between the mint mark and the denomination, grades below XF, and cert numbers cut off at the edge. Those were fixed against a development split, and the held-out slabs measured the result.

The held-out photos come from [Coins_NGC](https://universe.roboflow.com/vinayak-shanawad-j1grh/coins_ngc-dkotc) by Vinayak Shanawad (Roboflow Universe, CC BY 4.0; the uploader's rights are unverified). They are not redistributed here. Their labels were read by vision models, not checked by a person; the slabs' own barcodes confirm cert and grade on 79 of the 93 and contradict none.

### Phone-style robustness and where it fails

`pnpm phone` turns real slab photos into phone-style shots (slab small and off-centre on a desk, tilt, glare and a reflection stripe, defocus or motion blur, low light, noise, compression, messaging-app recompression; [worker/preship/phone.py](worker/preship/phone.py)). On the 3 Commons slabs, 48 degraded variants gave 0 false matches among 288 wrong orders. Correct orders still approved: mild 83%, typical 42%, rough 8%, awful 0%, with the rest sent to review. Strong glare and a small slab in the frame go with most failures.

These degradations are a guess at phone photos, applied to only three slabs. They show the direction of failure and are not a phone accuracy estimate. Testing on real phone photos is still to do.

## Limits (read these)

- **Real testing is NGC only, from one public dataset.** The photos are one uploader's, so lighting and framing vary less than real sellers' would. Synthetic labels are rendered in fonts the pipeline was developed against and flatter it.
- **PCGS is unverified on real slabs.** Its parser and barcode handling are written from the spec and tested only on synthetic labels.
- **Review rate is the weak point.** About one correct order in five goes to a person, even on studio-style photos.
- **The independent reader is Apple Vision, which only runs on macOS.** A Linux worker needs a vision-model reader in that slot (the interface exists in `reconcile`; it is not built or tested). Without it, off-Mac deployments fall back to OCR-only confidence and send most photos to review.
- **Nothing is deployed yet**, so there is no live demo link. Storage is local disk behind signed upload URLs; swapping in S3/R2 is a change to `web/lib/storage.ts` only.
- **Auth is demo-only** (pick an account, signed cookie, no passwords). Roles are checked in every route and backed by row-level security.
- Uploads are JPEG or PNG; HEIC is not decoded. The mock catalog and cert data are fake; a production cert lookup would use the grading services' official APIs with permission.
- The quality gate gives retake hints but does not block scanning; thresholds were set by hand, not tuned.
- The photos in `data/commons` are CC0, CC BY-SA or public domain; see `data/commons/manifest.json` for per-image attribution.
