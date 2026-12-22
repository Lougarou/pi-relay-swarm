import fs from "node:fs/promises";
import os from "node:os";
import type { ResourceSample, ResourceSampler } from "../types.ts";

export class NodeResourceSampler implements ResourceSampler {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async sample(): Promise<ResourceSample> {
    const stats = await fs.statfs(this.directory);
    return {
      availableCpuCores: Math.max(0, os.cpus().length - os.loadavg()[0]),
      availableMemoryBytes: os.freemem(),
      availableDiskBytes: Number(stats.bavail) * Number(stats.bsize),
    };
  }
}
