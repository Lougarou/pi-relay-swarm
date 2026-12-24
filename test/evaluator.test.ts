import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { aggregateScores, CommandEvaluator } from "../src/evaluator.ts";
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

test("evaluator repeats and aggregates scores with the requested reducer", async (t) => {
  const root = await tempDir(t);
  const script = path.join(root, "cycling-score.mjs");
  const counter = path.join(root, "counter.txt");
  await fs.writeFile(counter, "0\n");
  await fs.writeFile(script, `
    import fs from "node:fs";
    const counter = "counter.txt";
    const count = Number(fs.readFileSync(counter, "utf8")) + 1;
    fs.writeFileSync(counter, String(count));
    const scores = [30, 10, 20];
    console.log(JSON.stringify({ score: scores[(count - 1) % scores.length] }));
  `);
  const evaluator = new CommandEvaluator({
    command: process.execPath,
    args: [script],
    timeoutMs: 2_000,
    lowerIsBetter: true,
    repeat: 3,
    aggregate: "median",
  });
  const result = await evaluator.evaluate(root);
  assert.equal(result.score, 20);
  assert.deepEqual(result.scores, [30, 10, 20]);
  assert.equal(await fs.readFile(counter, "utf8"), "3");
  assert.equal(aggregateScores([10, 20], "median"), 15);
  assert.equal(aggregateScores([10, 20, 30], "mean"), 20);
  assert.equal(aggregateScores([10, 20, 30], "min"), 10);
  assert.equal(aggregateScores([10, 20, 30], "max"), 30);
});
