import { hasReachedTarget, isImprovement } from "./evaluator.ts";
import type { ReviewDecision, ReviewEvidence, Reviewer } from "./types.ts";

export class DeterministicReviewer implements Reviewer {
  async review(evidence: ReviewEvidence): Promise<ReviewDecision> {
    const current = evidence.current;
    if (current.status !== "completed" || current.scoreAfter === undefined) {
      return {
        action: "stop",
        stuck: true,
        reason: "The leg did not produce an evaluated artifact",
        evidence: [current.error ?? current.status],
      };
    }
    if (hasReachedTarget(current.scoreAfter, evidence.targetScore, evidence.lowerIsBetter)) {
      return {
        action: "stop",
        stuck: false,
        reason: "The verified target score was reached",
        evidence: [`score=${current.scoreAfter}`],
      };
    }

    const improved = current.scoreBefore !== undefined
      && isImprovement(current.scoreAfter, current.scoreBefore, evidence.lowerIsBetter);
    return {
      action: improved ? "continue" : "relay",
      stuck: !improved,
      reason: improved ? "The leg improved the verified score" : "The leg did not improve the verified score",
      evidence: [`before=${current.scoreBefore ?? "unknown"}`, `after=${current.scoreAfter}`],
    };
  }
}
