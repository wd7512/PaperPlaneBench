// Search policies over the shared environment. Each is a function (env, seed) that spends the
// whole budget. Only the way it picks the next design differs.
import { MAX_TRIES, RANGES, TOGGLE_ODDS, exampleParams, mutateParams, sampleParams, toDesign } from "../search.mjs";
import { rng } from "../../sim/sheet.js";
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

export function random(env, seed) {
  const r = rng(seed);
  while (!env.done) env.evaluate(propose(env, () => sampleParams(r)));
}

// Hill climb from the prompt's example design.
export function local(env, seed) {
  const r = rng(seed);
  let best = exampleParams(), score = env.evaluate(best).score;
  while (!env.done) {
    const params = propose(env, () => mutateParams(best, r));
    const res = env.evaluate(params);
    if (res.ok && res.score > score) [best, score] = [params, res.score];
  }
}

export const GENETIC = { population: 20, elites: 2, tournament: 3 };

export function genetic(env, seed, { population = GENETIC.population, elites = GENETIC.elites, tournament = GENETIC.tournament } = {}) {
  const r = rng(seed);
  const member = (params) => ({ params, score: env.evaluate(params).score });
  let pool = [];
  while (!env.done && pool.length < population) pool.push(member(propose(env, () => sampleParams(r))));
  const pick = () => {
    let best;
    for (let i = 0; i < tournament; i++) {
      const c = pool[Math.floor(r() * pool.length)];
      if (!best || c.score > best.score) best = c;
    }
    return best.params;
  };
  const cross = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, r() < 0.5 ? a[k] : b[k]]));
  while (!env.done) {
    const next = [...pool].sort((a, b) => b.score - a.score).slice(0, elites);
    while (!env.done && next.length < population)
      next.push(member(propose(env, () => mutateParams(cross(pick(), pick()), r))));
    pool = next;
  }
}

export const REINFORCE = { batch: 16, rate: 0.05, sigma: 0.25, minSigma: 0.08 };

// REINFORCE on the folding environment. Each stage has a linear policy of the observation:
// Gaussian over the fold dimensions and Bernoulli over the on/off choices.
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
  const folding = createFoldingEnv(env);
  let episodes = [], seen = 0, mean = 0;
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

export const POLICIES = { random, local, genetic, rl };
