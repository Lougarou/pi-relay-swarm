import assert from "node:assert/strict";
import test from "node:test";
import { EvaluationLog } from "../src/progress.ts";

test("evaluation log computes normalized distance, AUC, and threshold costs", () => {
  const log = new EvaluationLog(10, 2);
  log.record(8);
  log.record(2);

  assert.deepEqual(log.points(2).map((point) => point.normalizedDistance), [1, 0.75, 0]);
  assert.equal(log.finalNormalizedDistance(2), 0);
  assert.equal(log.normalizedAuc(2), 0.625);
  assert.equal(log.costToNormalizedDistance(0.75), 1);
  assert.equal(log.costToNormalizedDistance(0.5), 2);
  assert.equal(log.costToNormalizedDistance(0), 2);
});

test("early stops carry final distance forward only for fixed-budget curves", () => {
  const log = new EvaluationLog(10, 2);
  log.record(8);
  log.record(2);

  assert.deepEqual(log.points(4).map((point) => point.cost), [0, 1, 2, 3, 4]);
  assert.deepEqual(log.points(4).map((point) => point.normalizedDistance), [1, 0.75, 0, 0, 0]);
  assert.equal(log.normalizedAuc(4), 0.3125);
  assert.equal(log.scores.length, 2);
});

test("evaluation log supports higher-is-better scores", () => {
  const log = new EvaluationLog(0, 10, false);
  log.record(5);
  log.record(10);
  assert.deepEqual(log.points(2).map((point) => point.normalizedDistance), [1, 0.5, 0]);
  assert.equal(log.costToNormalizedDistance(0), 2);
});
