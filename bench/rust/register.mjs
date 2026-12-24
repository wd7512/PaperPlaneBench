// Switches the Rust parts on for everything that runs in this process and its worker threads:
//   node --import ./bench/rust/register.mjs bench/genetic.mjs ...
// The judge and the staged practice then fly with flight.mjs and builds wing lattices with vlm.mjs. sim/ is untouched.
import { registerHooks } from "node:module";

const root = new URL("../../", import.meta.url).href;
const swaps = [
  [`${root}bench/judge.js`, "../sim/panelFlight.js", "./flight.mjs"],
  [`${root}bench/practice.mjs`, "../sim/panelFlight.js", "./flight.mjs"],
  [`${root}sim/paper.js`, "./vlm.js", "./vlm.mjs"],
];

registerHooks({
  resolve(specifier, context, nextResolve) {
    const swap = swaps.find(([parent, name]) => context.parentURL === parent && specifier === name);
    return swap ? { url: new URL(swap[2], import.meta.url).href, shortCircuit: true } : nextResolve(specifier, context);
  },
});
