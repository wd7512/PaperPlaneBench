// Verifier: score the submitted file on the final launch set and write Harbor's reward files.
// reward = final score / score of the best known design, capped at 1. The raw score is kept beside it.
import fs from "node:fs";
import { judgeSubmission } from "../judge.js";

const { track, target } = JSON.parse(fs.readFileSync("/tests/config.json", "utf8"));
let result;
try {
  // The size limit only guards against a runaway file.
  if (fs.statSync("/app/plane.json").size > 1e6) throw Error("plane.json is too large");
  result = judgeSubmission(fs.readFileSync("/app/plane.json", "utf8"), { tracks: [track] });
} catch (error) {
  if (error.code !== "ENOENT" && error.message !== "plane.json is too large") throw error; // solver failure: no reward
  result = { ok: false, code: "NO_SUBMISSION", error: error.message, compositeScore: 0 };
}
const reward = Math.min(1, Math.round((result.compositeScore / target) * 1e4) / 1e4);
fs.mkdirSync("/logs/verifier", { recursive: true });
fs.writeFileSync("/logs/verifier/details.json", JSON.stringify(result, null, 2));
fs.writeFileSync("/logs/verifier/reward.json", JSON.stringify({ reward, score: result.compositeScore, valid: result.ok ? 1 : 0 }));
console.log(result.feedback ?? result.error, `\nreward ${reward}`);
