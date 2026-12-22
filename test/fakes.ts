import fs from "node:fs/promises";
import path from "node:path";
import type { LegRequest, LegResult, LegRunner, LegSessionInfo, Usage } from "../src/types.ts";

export class FakeLegRunner implements LegRunner {
  readonly requests: LegRequest[] = [];
  readonly sawWorkerOnlyFile: boolean[] = [];
  readonly environmentKeys: string[][] = [];
  private readonly values: number[];
  private readonly usage: Usage | undefined;

  constructor(values: number[], usage?: Usage) {
    this.values = [...values];
    this.usage = usage;
  }

  async run(request: LegRequest): Promise<LegResult> {
    this.requests.push(request);
    this.environmentKeys.push(Object.keys(request.environment));
    const workerFile = path.join(request.workspace, "tuning.js");
    this.sawWorkerOnlyFile.push(await exists(workerFile));

    const session: LegSessionInfo = {
      sessionId: request.legId,
      sessionFile: path.join(request.sessionDirectory, `${request.legId}.jsonl`),
    };
    await fs.writeFile(session.sessionFile, `${JSON.stringify({
      type: "session",
      version: 3,
      id: request.legId,
      cwd: request.workspace,
    })}\n`);
    await request.onSessionReady?.(session);

    const valuePath = path.join(request.workspace, "value.txt");
    const current = Number(await fs.readFile(valuePath, "utf8"));
    const next = this.values.shift() ?? current;
    await fs.writeFile(valuePath, `${next}\n`);
    await fs.writeFile(workerFile, `// worker-only tooling for ${request.legId}\n`);
    return {
      status: "completed",
      session,
      output: `fake leg wrote ${next}`,
      usage: this.usage ? { ...this.usage } : undefined,
    };
  }
}

export const unusedSampler = {
  async sample() {
    throw new Error("manual resource mode must not sample resources");
  },
};

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
