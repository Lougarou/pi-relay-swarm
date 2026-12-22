import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_LANDSCAPE,
  INITIAL_POSITION,
  TARGET_SCORE,
  globalPosition,
  middlePosition,
  mulberry32,
  scorePosition,
} from "../examples/swarm-solo-landscape.ts";

test("frozen landscape centers match the preregistered protocol", () => {
  assert.deepEqual(globalPosition(DEFAULT_LANDSCAPE), { x: 30, y: 29 });
  assert.deepEqual(middlePosition(DEFAULT_LANDSCAPE), { x: 16, y: 20 });
});

test("frozen landscape scores are deterministic and start above target", () => {
  const initial = scorePosition(INITIAL_POSITION, DEFAULT_LANDSCAPE);
  assert.ok(Number.isFinite(initial));
  assert.ok(initial > TARGET_SCORE);
  assert.equal(scorePosition(INITIAL_POSITION, DEFAULT_LANDSCAPE), initial);
  assert.equal(scorePosition({ x: 30, y: 29 }, DEFAULT_LANDSCAPE), 0.5);
});

test("the frozen grid contains target-reaching positions", () => {
  let best = Number.POSITIVE_INFINITY;
  for (let x = 0; x < DEFAULT_LANDSCAPE.grid; x += 1) {
    for (let y = 0; y < DEFAULT_LANDSCAPE.grid; y += 1) {
      best = Math.min(best, scorePosition({ x, y }, DEFAULT_LANDSCAPE));
    }
  }
  assert.ok(best <= TARGET_SCORE);
});

test("worker random streams repeat exactly for the same seed", () => {
  const left = mulberry32(123456);
  const right = mulberry32(123456);
  const leftValues = Array.from({ length: 32 }, () => left());
  const rightValues = Array.from({ length: 32 }, () => right());
  assert.deepEqual(leftValues, rightValues);
});
