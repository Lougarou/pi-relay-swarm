import assert from "node:assert/strict";
import test from "node:test";
import { ModelReviewer } from "../src/model-reviewer.ts";
import type { ReviewEvidence } from "../src/types.ts";

const evidence: ReviewEvidence = {
  objective: "Minimize score",
  lowerIsBetter: true,
  current: {
    legId: "leg-1",
    status: "completed",
    candidateId: "candidate-1",
    scoreBefore: 10,
    scoreAfter: 10,
    startedAt: "now",
  },
  history: [],
};

test("model reviewer uses a fresh structured call and reports usage", async () => {
  const calls: Array<{ context: any; options: any }> = [];
  const usage: unknown[] = [];
  const reviewer = new ModelReviewer({
    complete: async (_model, context, options) => {
      calls.push({ context, options });
      return {
        stopReason: "end",
        content: [{ type: "text", text: "```json\n{\"action\":\"relay\",\"stuck\":true,\"reason\":\"No progress\",\"evidence\":[\"score stayed 10\"]}\n```" }],
        usage: { totalTokens: 12 },
      };
    },
  }, { provider: "test", id: "reviewer" }, { onUsage: (value) => usage.push(value) });

  const first = await reviewer.review(evidence);
  await reviewer.review(evidence);
  assert.equal(first.action, "relay");
  assert.equal(first.stuck, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.cacheRetention, "none");
  assert.notEqual(calls[0].options.sessionId, calls[1].options.sessionId);
  assert.equal(calls[0].context.messages.length, 1);
  assert.equal(usage.length, 2);
});

test("model reviewer rejects malformed decisions", async () => {
  const reviewer = new ModelReviewer({
    complete: async () => ({ stopReason: "end", content: [{ type: "text", text: "not json" }] }),
  }, { provider: "test", id: "reviewer" });
  await assert.rejects(reviewer.review(evidence), SyntaxError);
});
