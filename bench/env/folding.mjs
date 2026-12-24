// Step-by-step view of the same environment for RL: one folding decision per step, and the
// design is flown after the last step. Rewards are 0 until then.
import { RANGES, TOGGLE_ODDS } from "../search.mjs";

export const STAGES = [
  { name: "nose_corner", toggles: ["useNose"], values: ["noseDepth", "noseInset"] },
  { name: "nose_tuck", toggles: ["useTuck"], values: ["tuck"] },
  { name: "wing_sweep", toggles: ["useSweep"], values: ["sweepTail"] },
  { name: "keel", toggles: [], values: ["keelHeight", "keelNoseFrac", "dihedral"] },
  { name: "winglet", toggles: ["useWinglet"], values: ["wingletSpan", "wingletAngle"] },
  { name: "shaping", toggles: ["sealed"], values: ["camber", "reflex", "washout"] },
];

const KEYS = [...Object.keys(RANGES), ...Object.keys(TOGGLE_ODDS)];
export const OBS_SIZE = STAGES.length + KEYS.length;

const unit = (x) => Math.min(1, Math.max(0, x));

export function createFoldingEnv(env) {
  let stage, params, obs;
  const observe = () => [...STAGES.map((_, i) => Number(i === stage)), ...obs];
  return {
    stages: STAGES,
    // Parameters of skipped folds stay mid-range. They have no effect on the design.
    reset() {
      stage = 0;
      params = Object.fromEntries(Object.entries(RANGES).map(([k, [lo, hi]]) => [k, (lo + hi) / 2]));
      for (const k of Object.keys(TOGGLE_ODDS)) params[k] = false;
      obs = KEYS.map(() => 0);
      return observe();
    },
    // action = { toggles: [boolean], values: [number in 0..1] }, sized by STAGES[step].
    step(action) {
      if (stage === undefined || stage >= STAGES.length) throw Error("Call reset() first");
      const s = STAGES[stage];
      if (action?.toggles?.length !== s.toggles.length || action?.values?.length !== s.values.length ||
          !action.values.every(Number.isFinite)) throw Error(`Invalid action for ${s.name}`);
      s.toggles.forEach((k, i) => {
        params[k] = Boolean(action.toggles[i]);
        obs[KEYS.indexOf(k)] = params[k] ? 1 : -1;
      });
      const used = s.name === "shaping" || !s.toggles.length || params[s.toggles[0]];
      s.values.forEach((k, i) => {
        if (!used) return;
        const [lo, hi] = RANGES[k], a = unit(action.values[i]);
        params[k] = lo + a * (hi - lo);
        obs[KEYS.indexOf(k)] = 2 * a - 1;
      });
      if (++stage < STAGES.length) return { obs: observe(), reward: 0, done: false, info: {} };
      const result = env.evaluate(params);
      return { obs: observe(), reward: result.score / 100, done: true, info: { params, result } };
    },
  };
}
