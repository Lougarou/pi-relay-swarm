import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

export async function tempDir(t: TestContext, prefix = "pi-relay-swarm-"): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

export function validConfig(root: string): Record<string, unknown> {
  return {
    objective: "Minimize the value",
    sourceWorkspace: path.join(root, "source"),
    runDirectory: path.join(root, "runs"),
    artifactPaths: ["value.txt"],
    evaluator: {
      command: process.execPath,
      args: ["score.mjs"],
    },
  };
}
