import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "./atomic-file.ts";
import type { RunManifest } from "./types.ts";

export class ManifestStore {
  readonly runDirectory: string;
  readonly filePath: string;

  constructor(runDirectory: string) {
    this.runDirectory = runDirectory;
    this.filePath = path.join(runDirectory, "manifest.json");
  }

  async create(manifest: RunManifest): Promise<void> {
    await fs.mkdir(this.runDirectory, { recursive: true });
    await writeFileAtomic(this.filePath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  async read(): Promise<RunManifest> {
    return JSON.parse(await fs.readFile(this.filePath, "utf8")) as RunManifest;
  }

  async update(mutate: (manifest: RunManifest) => void): Promise<RunManifest> {
    const manifest = await this.read();
    mutate(manifest);
    manifest.updatedAt = new Date().toISOString();
    await writeFileAtomic(this.filePath, `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  }
}

export function createRunId(): string {
  return randomUUID();
}
