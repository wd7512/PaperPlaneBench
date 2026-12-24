# Search method comparison

Six search methods, ten seeds each, on the seven tasks and on the joint score (one plane for all
seven): 480 runs. Every run could fly 1,000 designs. `genetic-staged` got the same number of practice
throws instead, which covered about 740 designs. Every score below is from the final launches.

![Average final score against designs flown](comparison.png)

## Final score at 1,000 designs (mean ± standard deviation of 10 runs)

| Task | random | local | rl | genetic | random-folds | genetic-staged | Best published |
|---|---:|---:|---:|---:|---:|---:|---:|
| cruiser | 33.6 ± 8.6 | 49.6 ± 15.6 | 28.8 ± 11.6 | **74.4 ± 19.1** | 47.6 ± 26.0 | 55.3 ± 20.0 | 58.1 |
| wr_distance | 88.0 ± 9.5 | 83.7 ± 10.8 | 77.4 ± 8.4 | **94.2 ± 4.7** | 78.5 ± 6.8 | 91.9 ± 6.4 | 100 |
| hang_time | 65.1 ± 18.3 | 78.6 ± 17.9 | 64.8 ± 21.5 | 89.6 ± 8.8 | 72.3 ± 22.9 | **90.5 ± 10.3** | 88.7 |
| ceiling_cap | 36.3 ± 8.5 | 48.6 ± 13.4 | 35.7 ± 9.1 | **68.0 ± 25.9** | 28.2 ± 8.2 | 59.5 ± 22.7 | 78.5 |
| crosswind | 51.0 ± 12.9 | 76.9 ± 11.1 | 53.1 ± 13.6 | **77.4 ± 24.6** | 48.7 ± 12.6 | 72.9 ± 17.7 | 79.3 |
| tail_payload | 38.3 ± 7.5 | **61.7 ± 10.5** | 32.3 ± 12.9 | 50.0 ± 28.9 | 54.9 ± 29.0 | 59.3 ± 22.7 | 46.1 |
| humid_thin | 69.8 ± 20.9 | 67.6 ± 21.4 | **84.3 ± 12.5** | 83.2 ± 11.7 | 54.2 ± 16.9 | 80.9 ± 10.0 | 86.0 |
| joint | 40.0 ± 6.2 | **53.8 ± 5.4** | 46.6 ± 5.1 | 51.4 ± 14.6 | 36.7 ± 4.6 | 48.7 ± 8.3 | 54.5 |

"Best published" is the best design in `showcase.json`. Bold marks the highest mean, not a proven
winner. In a permutation test between the best and second-best method, only `cruiser` falls below
p = 0.05, and only just (0.046).

## What holds up

- **Breeding beats random sampling of the same fold space.** `genetic` is ahead of `random-folds` on
  six tasks and the joint score (p < 0.05 each). `tail_payload` shows no difference.
- **Local search is strong on a small budget.** It leads at 100 and 250 designs, and on the joint
  score throughout. Genetic search passes it on the single-task average at about 500 designs and was
  still climbing at 1,000.
- **The basic RL agent does not beat random search on the single tasks** (average 54 against 55). It
  does better on `humid_thin` and on the joint score.
- **Staged practice did not help here.** It finished a little behind plain genetic search on the
  same number of throws.

## Limits

- `random`, `local` and `rl` search 17 parameters. The other three search fold sequences, a wider
  space, so a gap between the two groups mixes the method with the space.
- Scores are capped at 100. On every single task at least one run reached 100, so the cap can hide
  differences between the best planes.
- The methods' settings were not tuned for this comparison.
- `ceiling_cap` depends heavily on the assumed ceiling friction, which has no real measurement.
- The LLM agent is not included: its free quota does not allow ten repeats.
- Time: each single-task run took about 150 s of search and each joint run about 15 minutes, one
  thread per run with four runs on four cores. Methods differ little, so score against time has the
  same shape as the chart.

## Reproducing

```sh
(cd bench/rust && cargo build --release --target wasm32-unknown-unknown)
node --import ./bench/rust/register.mjs bench/compare.mjs --out runs/compare   # about 10 hours on 4 cores
node bench/compare.mjs --report --out runs/compare
```

A rerun skips the runs already saved. Runs used simulator hash `aadde8a1` with the Rust parts on. The
final planes of all 48 seed 1 runs were rescored in JavaScript and matched exactly. All results by
checkpoint are in [comparison.csv](comparison.csv).
