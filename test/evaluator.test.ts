import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { CommandEvaluator } from "../src/evaluator.ts";
import { tempDir } from "./helpers.ts";

test("evaluator accepts a JSON score after diagnostic output", async (t) => {
  const root = await tempDir(t);
  const script = path.join(root, "score.mjs");
  await fs.writeFile(path.join(root, "value.txt"), "12\n");
  await fs.writeFile(script, `
    import fs from "node:fs";
    console.log("diagnostic");
    console.log(JSON.stringify({ score: Number(fs.readFileSync("value.txt", "utf8")) }));
  `);
  const evaluator = new CommandEvaluator({
    command: process.execPath,
    args: [script],
    timeoutMs: 2_000,
    lowerIsBetter: true,
  });
  const result = await evaluator.evaluate(root);
  assert.equal(result.score, 12);
});

test("evaluator enforces its timeout", async (t) => {
  const root = await tempDir(t);
  const script = path.join(root, "slow.mjs");
  await fs.writeFile(script, "setTimeout(() => {}, 10_000);\n");
  const evaluator = new CommandEvaluator({
    command: process.execPath,
    args: [script],
    timeoutMs: 30,
    lowerIsBetter: true,
  });
  await assert.rejects(evaluator.evaluate(root), /timed out/);
});
