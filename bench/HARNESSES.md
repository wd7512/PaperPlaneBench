# Running other agent harnesses

`bench/agent.js` is the benchmark's own agent loop. The tools below let other harnesses fly planes with the same simulator. Report these results separately from the Node matrix: tools, budgets and prompts differ. None of these files change the simulator hash.

## MCP server

```sh
node bench/mcp-server.mjs --tracks core --max-tools 10               # stdio
node bench/mcp-server.mjs --tracks core --max-tools 10 --port 8123   # http://127.0.0.1:8123/mcp
```

It offers `inspect_geometry`, `simulate_plane` and `submit_final`. The server enforces the tool budget and never returns final scores. One process is one session. The stdio server is for trying the tools by hand: a client with file access can read this repository, including the known designs and final launch conditions.

## opencode with a tool budget

```sh
node bench/run-opencode.mjs --model opencode/<id> --tracks all --max-tools 10 --repeats 3 --out runs/opencode
node bench/run-opencode.mjs --model local/<id> --base-url http://127.0.0.1:11434/v1
npm run replay -- runs/opencode/*.json
```

This needs Linux, [bubblewrap](https://github.com/containers/bubblewrap) and opencode (tested with 1.19.6 and 2.6.7). The prompt matches `bench/agent.js`. opencode runs in a sandbox without this repository, the home directory or host environment variables, and all its built-in tools are denied. The simulator stays outside. Quota errors, provider errors and timeouts are saved as incomplete sessions unless a design was already submitted.

## Timed Harbor tasks

```sh
node bench/harbor/build-tasks.mjs --tracks all --minutes 15   # writes dist/harbor/<track>
harbor run -p dist/harbor/ceiling-cap -a oracle
```

Each track becomes a [Harbor](https://pypi.org/project/harbor/) task limited by wall-clock time instead of tool calls. The agent has a shell, runs `plane check` and `plane fly` as often as it likes, and is scored on `/app/plane.json` when time runs out.

- **Isolation:** the simulator runs in a second container, and the verifier in a third that starts after the agent stops. The agent's container has no benchmark code.
- **Reward:** the final score divided by that of the best design in `bench/showcase.json`, capped at 1. A reward of 1 means matching it. `reward.json` also holds the raw score.
- **Practice log:** every practice call is saved with its time in the `practice.jsonl` artifact, to plot the best score against time.
- **MCP:** the task also declares the simulator as an MCP server. Harnesses that ignore it still have the `plane` command.
- **Network:** the agent has no internet while it works, so it cannot look up designs or this repository. The simulator shares its network and stays reachable. Agent setup runs before the cut-off. Open only the model's address: `harbor run ... --allow-agent-host api.example.com`, or build the tasks with `--allow-host <host or IP>` for runners that do not pass that flag. harbor-research-runner on a bridge network needs `--allow-host` set to its `proxy.container_host`. Anything reachable through an allowed host stays reachable, so do not allow a general proxy.
- **Comparability:** practice flights take CPU time, so compare runs only on similar machines at the same concurrency.

## Running a model on the timed tasks (harbor-research-runner)

```sh
node bench/harbor/study.mjs --hrr ../harbor-research-runner                 # all 7 tracks, 3 repeats, 15 minutes each
node bench/harbor/study.mjs --hrr ../harbor-research-runner --tracks crosswind --repeats 1 --minutes 5
node bench/harbor/study.mjs --hrr ../harbor-research-runner --resume <run id>
```

This builds the tasks, checks them with their reference solutions, builds opencode 2.6.7 if needed, and runs [harbor-research-runner](https://github.com/wd7512/harbor-research-runner) (install it with `uv sync`). Everything is written under `runs/hrr/`. `results/<run id>/curve.csv` has one row per practice flight: flights used, seconds, practice score, and the best practice design's final score. `summary.csv` has one row per trial.

- **Key:** set `OPENROUTER_API_KEY`. `openrouter_free_only_key` is used for models ending in `:free`.
- **Free quota:** an OpenRouter account that has bought under $10 of credit gets [50 free requests a day](https://openrouter.ai/docs/api/reference/limits) across all keys and models. One 15-minute trial has used 30. A run that hits the limit halts and can be resumed the next day.
- **Other models:** `--model openrouter/<id>:free` works without an hrr model card. On 2026-12-24 `scaledown/toolcall:free` still answered with the daily limit used up, but it only returns tool calls, and its one 5-minute crosswind trial made no valid plane.
- **Behind an HTTPS proxy:** hrr's model proxy ignores `HTTPS_PROXY`, so the script runs `relay.mjs` on loopback to send model requests through it. `hrr build-harness` does not pass proxy settings into `docker build` either, so build the image there by hand first.

## Genetic search

Ten repeats of each search method are compared in [COMPARISON.md](COMPARISON.md).

```sh
node bench/genetic.mjs --tracks ceiling_cap --population 48 --generations 20 --seed 3
node bench/genetic.mjs --tracks ceiling_cap --population 16 --generations 5 --profile   # where the CPU time goes
node bench/genetic.mjs --tracks ceiling_cap --strategy random --seed 3                  # baseline
```

No LLM is involved. Each genome is a fold sequence plus shaping values. The search breeds on the practice launches, then scores the best design once on the final launches. A run with the same settings gives the same result for any number of workers, and saves the winner's ancestors.

Results on `ceiling_cap`, population 48, 20 generations, flown before the ceiling contact fix (so are the seven-task results below, except the published best):

| Seed | Genetic: practice | Genetic: final | Random: practice | Random: final |
|---|---:|---:|---:|---:|
| 1 | 57.7 | 21.2 | 26.4 | 21.3 |
| 2 | 86.4 | 53.8 | 45.0 | 34.8 |
| 3 | 98.1 | 97.8 | 43.1 | 16.9 |

- **Not comparable with the model arms:** a run flies about 900 designs. Report it separately.
- **Practice scores overstate:** practice has two similar throws, and a design can suit those alone.
- **After the ceiling contact fix** the seed 3 winner scores 96.0, not 97.8. The table above is from before the fix.
- **The seed 3 winner** is `bench/submissions/genetic-ceiling-cap.json`. It touches the ceiling on all 24 final launches and skims along it, so it depends on how the simulator models that contact.
- **Video:** `node bench/video/genetic-video.mjs <result.json> <out.mp4>` shows the winner's ancestors in flight. It needs ffmpeg and Playwright.

### Staged practice

`--staged` flies every design once and only promising ones four more times, on launches that vary
speed and angle inside each track's range (`bench/practice.mjs`). No final launch or folding error
is practised. `--save run.jsonl` keeps every result, so rerunning the same command after a crash
resumes it. Staged practice costs more per plane: on `ceiling_cap` with 4 cores it measured 328
planes a minute against 412 for the two-throw practice.

```sh
node bench/genetic.mjs --tracks cruiser --population 100 --generations 20 --seed 1 --staged --save runs/cruiser.jsonl
```

Final scores, population 100, 20 generations, one seed each (`all` is one design scored on all seven):

| Tracks | Genetic | Random | Best in showcase.json |
|---|---:|---:|---:|
| cruiser | 89.3 | 85.4 | 58.1 |
| wr_distance | 99.7 | 83.6 | 100 |
| hang_time | 96.4 | 78.5 | 88.7 |
| ceiling_cap | 63.3 | 47.0 | 78.5 |
| crosswind | 87.0 | 34.0 | 79.3 |
| tail_payload | 72.6 | 64.0 | 46.1 |
| humid_thin | 74.4 | 43.8 | 86.0 |
| all | 51.4 | 35.7 | 54.5 |

One seed is not proof that breeding beats random search, and these runs fly far more designs than
the model arms. `wr_distance` scores stop at 100: the genetic winner flies 49 m and the showcase
design 57 m. The `hang_time` winner is flagged as buckled.
