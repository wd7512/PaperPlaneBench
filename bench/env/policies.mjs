// Search policies over the shared environment. Each is a function (env, seed), possibly async, that
// spends the whole budget. Only the way it picks the next design differs. All of them are first
// given the same starter pack (starters.mjs), and it is flown first.
import { MAX_TRIES, RANGES, TOGGLE_ODDS, mutateParams, sampleParams, toDesign } from "../search.mjs";
import { rng } from "../../sim/sheet.js";
import { createPool, evolve } from "../genetic.mjs";
import { createFoldingEnv, OBS_SIZE, STAGES } from "./folding.mjs";

// Draw until the design passes the free validity check.
function propose(env, make) {
  let params;
  for (let i = 0; i < MAX_TRIES; i++) {
    params = make();
    if (env.valid(toDesign(params, "candidate"))) break;
  }
  return params;
}

const bestOf = (starters) => starters.reduce((a, b) => (!a || b.score > a.score ? b : a), null);

export function random(env, seed) {
  const r = rng(seed);
  env.start();
  while (!env.done) env.evaluate(propose(env, () => sampleParams(r)));
}

// Hill climb from the best starter, or from a random design if the pack is empty.
export function local(env, seed) {
  const r = rng(seed);
  let { params: best, score } = bestOf(env.start()) ?? {};
  if (!best) {
    best = propose(env, () => sampleParams(r));
    score = env.evaluate(best).score;
  }
  while (!env.done) {
    const params = propose(env, () => mutateParams(best, r));
    const res = env.evaluate(params);
    if (res.ok && res.score > score) [best, score] = [params, res.score];
  }
}

// The genetic search of bench/genetic.mjs, with the environment as its evaluator. Its genomes are
// fold sequences, a wider space than the other policies use, so compare it with `random-folds`.
export const GENETIC = { population: 48 };

async function breed(strategy, env, seed, { population = GENETIC.population, workers = 0 } = {}) {
  // Enough generations to use the budget. Elites are not flown again.
  const elites = Math.max(2, Math.round(population / 12));
  const generations = 1 + Math.max(0, Math.ceil((env.budget - population) / (population - (strategy === "genetic" ? elites : 0))));
  const threads = workers > 0 ? createPool(workers, env.tracks) : null;
  const pool = {
    // Children beyond the budget are not flown.
    map: async (designs) => {
      if (!threads) return designs.map((design) => ({ score: env.done ? 0 : env.evaluate(design).score }));
      const flown = designs.slice(0, env.budget - env.designs);
      const results = await threads.map(flown);
      results.forEach((r, i) => env.record(flown[i], r.score));
      return designs.map((_, i) => results[i] ?? { score: 0 });
    },
    close: async () => threads?.close(),
  };
  await evolve({ tracks: env.tracks, population, generations, seed, strategy, pool, starters: env.starters.map((s) => s.design) });
}

export const genetic = (env, seed, options) => breed("genetic", env, seed, options);
export const randomFolds = (env, seed, options) => breed("random", env, seed, options);

// Probability of keeping each on/off choice of the starter.
const STARTER_ODDS = 0.9;
export const REINFORCE = { batch: 16, rate: 0.05, sigma: 0.25, minSigma: 0.08 };

// REINFORCE on the folding environment. Each stage has a linear policy of the observation:
// Gaussian over the fold dimensions and Bernoulli over the on/off choices. It is given the starter
// pack as its initial policy: it begins centred on the best starter, and still explores around it.
export function rl(env, seed, { batch = REINFORCE.batch, rate = REINFORCE.rate, sigma = REINFORCE.sigma, minSigma = REINFORCE.minSigma } = {}) {
  const r = rng(seed);
  const gaussian = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const linear = (bias) => ({ w: new Array(OBS_SIZE).fill(0), b: bias });
  const out = (l, obs) => l.w.reduce((sum, w, i) => sum + w * obs[i], l.b);
  const sigmoid = (x) => 1 / (1 + Math.exp(-x));
  const heads = STAGES.map((s) => ({
    toggles: s.toggles.map((k) => linear(Math.log(TOGGLE_ODDS[k] / (1 - TOGGLE_ODDS[k])))),
    values: s.values.map(() => linear(0.5)),
  }));
  const flown = env.start(), start = bestOf(flown)?.params;
  if (start) STAGES.forEach((s, i) => {
    s.toggles.forEach((k, j) => { heads[i].toggles[j].b = Math.log(start[k] ? STARTER_ODDS / (1 - STARTER_ODDS) : (1 - STARTER_ODDS) / STARTER_ODDS); });
    s.values.forEach((k, j) => { heads[i].values[j].b = (start[k] - RANGES[k][0]) / (RANGES[k][1] - RANGES[k][0]); });
  });
  const folding = createFoldingEnv(env);
  // The starters' scores begin the reward baseline.
  let episodes = [], seen = flown.length, mean = flown.reduce((sum, s) => sum + s.score / 100, 0) / (flown.length || 1);
  while (!env.done) {
    let obs = folding.reset(), step;
    const grads = [];
    for (const head of heads) {
      const action = { toggles: [], values: [] };
      for (const l of head.toggles) {
        const p = sigmoid(out(l, obs)), on = r() < p;
        action.toggles.push(on);
        grads.push({ l, obs, g: Number(on) - p });
      }
      for (const l of head.values) {
        const mu = out(l, obs), a = mu + sigma * gaussian();
        action.values.push(a);
        grads.push({ l, obs, g: (a - mu) / sigma }); // scaled by sigma to bound the step
      }
      step = folding.step(action);
      obs = step.obs;
    }
    mean += (step.reward - mean) / ++seen;
    episodes.push({ grads, reward: step.reward });
    if (episodes.length < batch) continue;
    const spread = Math.sqrt(episodes.reduce((s, e) => s + (e.reward - mean) ** 2, 0) / batch) || 1;
    for (const e of episodes) {
      const advantage = (e.reward - mean) / spread;
      for (const { l, obs: o, g } of e.grads) {
        const d = (rate * advantage * g) / batch;
        l.b += d;
        for (let i = 0; i < o.length; i++) l.w[i] += d * o[i];
      }
    }
    episodes = [];
    sigma = Math.max(minSigma, sigma * 0.97);
  }
}

export const POLICIES = { random, local, rl, genetic, "random-folds": randomFolds };
