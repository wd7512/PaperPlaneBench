# PaperPlaneBench

PaperPlaneBench evaluates how language models design folded A4 planes under simulation feedback. A submission specifies sequential folds and shaping. A geometry validator checks the design before a flexible-paper simulator evaluates its flights.

**Version 4 is a new scoring protocol.** Current model results are in [bench/leaderboard.json](bench/leaderboard.json): each score is the mean of three sessions with five proposals and written feedback. The [archived leaderboard](bench/results.json), paper figures and LaTeX table describe earlier experiments. The website, videos and arena use the v4.2 simulator with model, reference, search and record designs ([showcase](bench/showcase.json)). Since v4.2 wing lift comes from a per-design vortex lattice, checked against AeroSandbox and published flat-plate data in [bench/validation](bench/validation/README.md). See the [historical audit](paper/REVIEW.md) for limitations. The simulator has not been validated against measured flights.

## Reproduce a local evaluation

Use Node 24.8.0 and the dependency lockfile. The following commands require no provider credentials. Choose an empty output directory for a new experiment.

```sh
npm ci
npm test
npm run build
npm run probes
node bench/runner.js --dir bench/submissions --references --out runs/local
npm run replay -- runs/local/*.json
```

Replay recomputes scores from stored designs, checks per-launch values and rejects incompatible manifests. See the [v4 protocol](paper/PROTOCOL.md) for selection, failure handling, statistics and limitations. Use `npm run judge -- bench/submissions/sample-swept-needle.json --track cruiser` for one design.

## Tasks and tracks

A **generalist** submits one design for the selected tracks. A **specialist** starts an independent session for each track. Report them separately. Scores map each primary metric between two anchors to 20 and 100 points. The lower anchor is the Classic Dart reference. The upper anchor is 1.1 times the best known design, recomputed with `node bench/calibrate.mjs` whenever the simulator changes (see [calibration.json](bench/calibration.json)).

| Track | Conditions | Primary metric | Anchors |
|---|---|---|---|
| cruiser | 80 gsm, 10–12 m/s | distance (m) | 13.1, 19.7 |
| wr_distance | 100 gsm, 28–34 m/s | distance (m) | 11.6, 49.6 |
| hang_time | 80 gsm, 68–76° | time aloft (s) | 2.8, 8.2 |
| ceiling_cap | 2.8 m ceiling, contact deflects the plane | distance (m) | 14.2, 21.5 |
| crosswind | ±2.5 m/s | distance less half the absolute drift, floored at zero (m) | 11.2, 17.5 |
| tail_payload | 0.5 g point mass 80 mm aft of sheet centre | distance (m) | 14.3, 21.4 |
| humid_thin | 60 gsm, 85% relative humidity | distance (m) | 11.6, 22.5 |

## Launcher tasks

Two extra tasks use a simulation of the [machine launcher](hardware/SHOPPING_LIST_AND_BUILD_GUIDE.md): tune its angle and power for a fixed Classic Dart, or design a plane together with its launch settings. They are scored separately from the tracks above. See [bench/LAUNCHER.md](bench/LAUNCHER.md).

## Search environment

Random search, local search, a basic RL agent and the [genetic search](bench/HARNESSES.md) share one environment (`bench/env/`). A design goes in, and the judge's score and flight diagnostics come out. Every policy gets the same budget of flown designs, logs the same history and is scored on the held-out final grid. Designs that fail validation cost nothing.

```sh
node bench/env/run.mjs --policy all --tracks cruiser --budget 300 --repeats 5 --out runs/env
```

`createEnv` takes a whole design at once. `createFoldingEnv` offers the same environment one folding step at a time, with a reward after the last step, for RL agents. A new policy is a function of `(env, seed)` in `bench/env/policies.mjs`. `random`, `local` and `rl` search the 17 parameters of `bench/search.mjs`. `genetic` searches fold sequences, so compare it with `random-folds`, which samples the same space.

### Starter pack

Every method is given the same planes before it starts, so none has a head start. By default this is the example plane in [the prompt](bench/prompt.md). `--starters pack.json` gives your own (one design or a list, built from the 17-parameter primitives) and `--starters none` gives nothing. `bench/env/run.mjs`, `bench/compare.mjs`, `bench/genetic.mjs` and the timed Harbor tasks take the option. Starters are flown first and count against the budget. Everything else a method starts from is random. Each method uses the pack in its own way: `local` climbs from the best starter, the genetic searches put the starters in the first generation, `rl` begins its policy centred on the best one, `random` only records them, and a model sees them and their practice scores in its task.

## Model experiments

These commands make paid API requests. Set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` for the chosen provider. Set `MODEL` to a model identifier and `N` to the planned number of replicate blocks. Vision uses the lockfile's Playwright Chromium.

```sh
npx playwright install chromium --only-shell
node bench/run-paper-matrix.mjs --provider openai --model "$MODEL" --repeats "$N" --out runs/study
npm run replay -- runs/study/*.json
node bench/summarize.mjs runs/study/*.json
```

The generalist matrix runs one zero-shot session and three five-proposal sessions per block. A failed session is saved as incomplete and the matrix continues. To retry it, rerun with `--group <id>` and the same `--out`; complete sessions are skipped. `--feedback raw` removes design advice from feedback and `--no-example` removes the example design from the prompt. For a separate specialist study use `node bench/runner.js --mode specialist --tracks core --agentic --max-tools 10 --provider openai --model "$MODEL" --repeats "$N" --out runs/specialists`. The [Inspect adapter](inspect_eval/README.md) has its own message and submission policy. To use opencode, another MCP client or timed Harbor tasks, see [other harnesses](bench/HARNESSES.md).

Non-model baselines use the same budget, development evaluator and selection rule. They need no credentials:

```sh
node bench/runner.js --search random --turns 5 --repeats "$N" --tracks all --out runs/study
node bench/runner.js --search local --turns 5 --repeats "$N" --tracks all --out runs/study
```

## Design tools

- [Prompt and design schema](bench/prompt.md)
- `npm run export-svg -- bench/submissions/sample-swept-needle.json` produces a printable A4 guide.
- `node bench/make-showcase.mjs` rescores the reference planes, the calibration search designs, the real-world record designs in [`bench/records`](bench/records/README.md) with the current simulator, and adds the model results from `bench/leaderboard.json`, into `bench/showcase.json`.
- `zsh bench/run-study.sh <name> <repeats> <provider:model> ...` runs every track and launcher task for a set of models (paid API calls, resumable). `node bench/make-leaderboard.mjs runs/<name>` turns the finished study into `bench/leaderboard.json`.
- `npm run build` generates `dist/race.html` from the showcase (copy it to `docs/app.html` for the site). `node bench/make-pdfs.mjs` regenerates the gallery previews and fold guides, and `node bench/record-race.mjs --track <id> --out docs/<name>.mp4` re-records a race video. `npm run record-clips` re-records the site's task clips in `docs/clips/` (add task names to redo only some).
- `npm run figures` regenerates legacy figures from the archive only.
