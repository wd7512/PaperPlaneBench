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

## Genetic search

```sh
node bench/genetic.mjs --tracks ceiling_cap --population 48 --generations 20 --seed 3
node bench/genetic.mjs --tracks ceiling_cap --population 16 --generations 5 --profile   # where the CPU time goes
node bench/genetic.mjs --tracks ceiling_cap --strategy random --seed 3                  # baseline
```

No LLM is involved. Each genome is a fold sequence plus shaping values. The search breeds on the practice launches, then scores the best design once on the final launches. A run with the same settings gives the same result for any number of workers, and saves the winner's ancestors.

Results on `ceiling_cap`, population 48, 20 generations:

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
