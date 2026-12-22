export interface ProgressPoint {
  cost: number;
  bestScore: number;
  normalizedDistance: number;
}

export class EvaluationLog {
  readonly scores: number[] = [];
  private readonly initialScore: number;
  private readonly targetScore: number;
  private readonly lowerIsBetter: boolean;
  private readonly initialDistance: number;

  constructor(initialScore: number, targetScore: number, lowerIsBetter = true) {
    if (!Number.isFinite(initialScore) || !Number.isFinite(targetScore)) {
      throw new Error("Initial and target scores must be finite");
    }
    this.initialScore = initialScore;
    this.targetScore = targetScore;
    this.lowerIsBetter = lowerIsBetter;
    this.initialDistance = lowerIsBetter
      ? Math.max(0, initialScore - targetScore)
      : Math.max(0, targetScore - initialScore);
  }

  record(score: number): void {
    if (!Number.isFinite(score)) throw new Error("Evaluation scores must be finite");
    this.scores.push(score);
  }

  points(budget = this.scores.length): ProgressPoint[] {
    if (!Number.isInteger(budget) || budget < 0) throw new Error("Budget must be a non-negative integer");
    const denominator = this.initialDistance === 0 ? 1 : this.initialDistance;
    const points: ProgressPoint[] = [{
      cost: 0,
      bestScore: this.initialScore,
      normalizedDistance: this.initialDistance === 0 ? 0 : 1,
    }];
    let best = this.initialScore;
    for (let cost = 1; cost <= budget; cost += 1) {
      if (cost <= this.scores.length) {
        const score = this.scores[cost - 1];
        best = this.lowerIsBetter ? Math.min(best, score) : Math.max(best, score);
      }
      const rawDistance = this.lowerIsBetter
        ? Math.max(0, best - this.targetScore)
        : Math.max(0, this.targetScore - best);
      points.push({
        cost,
        bestScore: best,
        normalizedDistance: this.initialDistance === 0 ? 0 : rawDistance / denominator,
      });
    }
    return points;
  }

  finalNormalizedDistance(budget = this.scores.length): number {
    return this.points(budget).at(-1)?.normalizedDistance ?? 0;
  }

  normalizedAuc(budget = this.scores.length): number {
    if (budget === 0) return 0;
    const points = this.points(budget);
    let area = 0;
    for (let index = 1; index < points.length; index += 1) {
      const previous = points[index - 1];
      const current = points[index];
      area += (previous.normalizedDistance + current.normalizedDistance)
        * (current.cost - previous.cost) / 2;
    }
    return area / budget;
  }

  costToNormalizedDistance(threshold: number): number | null {
    const point = this.points().find((candidate) =>
      candidate.normalizedDistance <= threshold + 1e-12,
    );
    return point?.cost ?? null;
  }
}
