# Search method comparison

Six search methods, ten seeds each, on the seven tasks and on the joint score (one plane for all
seven), in two settings: **no starter** (every method begins from nothing) and **starter** (every
method is given the prompt's example plane first). That is 960 runs. Every run could fly 1,000
designs. `genetic-staged` got the same number of practice throws instead. Every score below is from
the final launches.

![Average final score against designs flown](comparison.png)

## What the starter pack changes

Change in final score at 1,000 designs from no starter to starter:

| Method | Average of 7 tasks | Joint |
|---|---:|---:|
| local | 56.3 → 66.7 | 43.2 → 53.8 |
| rl | 53.8 → 59.6 | 46.6 → 47.5 |
| genetic-staged | 72.9 → 77.4 | 48.7 → 49.7 |
| genetic | 76.7 → 74.2 | 51.4 → 47.1 |
| random | 54.6 → 54.6 | 40.0 → 40.0 |
| random-folds | 54.9 → 54.9 | 36.7 → 36.7 |

- **`local` depends most on the starter.** It gains about 10 points (permutation test on seed
  averages: p = 0.004 on the tasks, 0.011 joint). Without it, `local` is no better than random search.
  Its lead on the joint score in the earlier comparison came from being the only method given a plane.
- **`rl` gains on the single tasks** (p = 0.049) but not on the joint score.
- **The genetic searches show no clear change** (all p > 0.2).
- **The random searches cannot use a plane**, so they do not change.

## What holds up

- **Genetic search leads on the single tasks in both settings.** Without a starter `genetic` averages
  77 against 56 for `local`. With one, `genetic` (74) and `genetic-staged` (77) are both ahead of
  `local` (67), p < 0.01. The two genetic searches cannot be told apart.
- **The joint score has no clear winner between the best methods.** `genetic` is highest without a
  starter and `local` with one, but neither is clearly ahead of `genetic-staged`.
- **With a starter, `local` and `rl` lead on a small budget.** At 100 and 250 designs they are ahead
  on the single-task average. `genetic` passes them by 500 and `genetic-staged` by 1,000.

## Final score at 1,000 designs (mean ± standard deviation of 10 runs)

Bold marks the highest mean, not a proven winner. "Best published" is the best design in
`showcase.json`.

### No starter

| Task | random | local | rl | genetic | random-folds | genetic-staged | Best published |
|---|---:|---:|---:|---:|---:|---:|---:|
| cruiser | 33.6 ± 8.6 | 41.0 ± 15.3 | 28.8 ± 11.6 | **74.3 ± 19.1** | 47.6 ± 26.0 | 55.3 ± 20.0 | 58.1 |
| wr_distance | 88.0 ± 9.5 | 75.8 ± 16.3 | 77.4 ± 8.4 | **94.2 ± 4.7** | 78.5 ± 6.8 | 91.9 ± 6.4 | 100 |
| hang_time | 65.1 ± 18.3 | 69.2 ± 20.2 | 64.8 ± 21.5 | 89.6 ± 8.8 | 72.3 ± 22.9 | **90.5 ± 10.3** | 88.7 |
| ceiling_cap | 36.3 ± 8.5 | 40.7 ± 16.1 | 35.6 ± 9.1 | **68.0 ± 25.9** | 28.2 ± 8.2 | 59.5 ± 22.7 | 78.5 |
| crosswind | 51.0 ± 12.9 | 58.7 ± 17.5 | 53.1 ± 13.6 | **77.4 ± 24.6** | 48.7 ± 12.6 | 72.9 ± 17.7 | 79.3 |
| tail_payload | 38.3 ± 7.5 | 43.9 ± 15.1 | 32.3 ± 12.9 | 50.0 ± 28.9 | 54.9 ± 29.0 | **59.3 ± 22.7** | 46.1 |
| humid_thin | 69.8 ± 20.9 | 64.4 ± 18.3 | **84.3 ± 12.5** | 83.2 ± 11.7 | 54.2 ± 16.9 | 80.9 ± 10.0 | 86.0 |
| joint | 40.0 ± 6.2 | 43.2 ± 10.8 | 46.6 ± 5.1 | **51.4 ± 14.6** | 36.7 ± 4.6 | 48.7 ± 8.3 | 54.5 |

### Starter

| Task | random | local | rl | genetic | random-folds | genetic-staged | Best published |
|---|---:|---:|---:|---:|---:|---:|---:|
| cruiser | 33.6 ± 8.6 | 49.6 ± 15.6 | 29.9 ± 10.3 | **66.8 ± 32.6** | 47.6 ± 26.0 | 65.7 ± 21.3 | 58.1 |
| wr_distance | 88.0 ± 9.5 | 83.7 ± 10.8 | 82.8 ± 14.8 | **92.8 ± 5.7** | 78.5 ± 6.8 | 91.5 ± 6.6 | 100 |
| hang_time | 65.1 ± 18.3 | 78.6 ± 17.9 | 80.8 ± 14.6 | 88.3 ± 14.3 | 72.3 ± 22.9 | **93.9 ± 7.9** | 88.7 |
| ceiling_cap | 36.3 ± 8.5 | 48.6 ± 13.4 | 36.4 ± 12.5 | 64.3 ± 25.2 | 28.2 ± 8.2 | **75.8 ± 21.6** | 78.5 |
| crosswind | 51.0 ± 12.9 | **76.9 ± 11.1** | 60.2 ± 20.5 | 74.7 ± 21.7 | 48.7 ± 12.6 | 73.0 ± 17.5 | 79.3 |
| tail_payload | 38.3 ± 7.5 | 61.7 ± 10.5 | 47.5 ± 16.9 | 58.7 ± 18.6 | 54.9 ± 29.0 | **63.3 ± 22.1** | 46.1 |
| humid_thin | 69.8 ± 20.9 | 67.6 ± 21.4 | **79.3 ± 16.4** | 73.7 ± 24.3 | 54.2 ± 16.9 | 78.5 ± 11.3 | 86.0 |
| joint | 40.0 ± 6.2 | **53.8 ± 5.4** | 47.5 ± 5.1 | 47.1 ± 11.6 | 36.7 ± 4.6 | 49.7 ± 9.6 | 54.5 |

## Limits

- One starter plane was tested, a modest one (mean score 19 on the single tasks).
- Each method uses the starter differently. `rl` begins its policy centred on it, which is one of
  several possible choices.
- Without a starter `local` climbs from a single random design, so a version that sampled several
  first might do better.
- `random`, `local` and `rl` search 17 parameters. The other three search fold sequences, a wider
  space, so a gap between the two groups mixes the method with the space.
- Scores are capped at 100. The methods' settings were not tuned. `ceiling_cap` depends heavily on
  the assumed ceiling friction. The LLM agent is not included.

## Reproducing

```sh
npm ci && npm run build:rust
node bench/compare.mjs --starters none --out runs/nostarter
node bench/compare.mjs --out runs/starter
```

A rerun skips the runs already saved. Each setting took under 10 hours on 4 cores. All runs used
simulator hash `534bb23a` with the Rust engine. All results by checkpoint are in
[comparison.csv](comparison.csv).
