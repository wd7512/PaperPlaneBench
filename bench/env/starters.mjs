// The starter pack: the planes that every method is given before it starts, so that all of them
// begin with the same information. Anything else a method starts from is random.
// A pack is a JSON file holding one design or a list of them. Without a file it is the prompt's
// example plane. "none" gives an empty pack.
import fs from "node:fs";
import { designParams, examplePlane, toDesign } from "../search.mjs";

export function loadStarters(file) {
  if (file === "none") return [];
  if (!file) return [examplePlane()];
  return [JSON.parse(fs.readFileSync(file, "utf8"))].flat();
}

// Each starter in both forms the methods use: a design, and the parameters that rebuild it.
export function starterPack(designs) {
  const pack = designs.map((d, i) => {
    const params = designParams(d);
    return { params, design: toDesign(params, d.name ?? `starter ${i + 1}`) };
  });
  if (new Set(pack.map((s) => JSON.stringify(s.params))).size < pack.length) throw Error("The starter pack repeats a plane");
  return pack;
}
