import type { RelayConfig, ResourceReserve, ResourceSampler } from "../types.ts";

export interface ResourceLease {
  release(): void;
}

function abortError(): Error {
  const error = new Error("Resource acquisition aborted");
  error.name = "AbortError";
  return error;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class ResourceScheduler {
  private active = 0;
  private reserved: ResourceReserve = { cpuCores: 0, memoryBytes: 0, diskBytes: 0 };
  private rejection = "not-acquired";

  private readonly maxParallelLegs: number;
  private readonly resourceMode: RelayConfig["resourceMode"];
  private readonly perLegReserve: ResourceReserve;
  private readonly hostHeadroom: ResourceReserve;
  private readonly pollIntervalMs: number;
  private readonly sampler: ResourceSampler;

  constructor(config: RelayConfig, sampler: ResourceSampler) {
    this.maxParallelLegs = config.maxParallelLegs;
    this.resourceMode = config.resourceMode;
    this.perLegReserve = config.perLegReserve;
    this.hostHeadroom = config.hostHeadroom;
    this.pollIntervalMs = config.resourcePollIntervalMs;
    this.sampler = sampler;
  }

  get activeLegs(): number {
    return this.active;
  }

  get lastRejection(): string {
    return this.rejection;
  }

  async acquire(signal?: AbortSignal): Promise<ResourceLease> {
    while (true) {
      if (signal?.aborted) throw abortError();
      const lease = await this.tryAcquire();
      if (lease) return lease;
      await wait(this.pollIntervalMs, signal);
    }
  }

  async tryAcquire(): Promise<ResourceLease | undefined> {
    if (this.active >= this.maxParallelLegs) {
      this.rejection = "maxParallelLegs";
      return undefined;
    }

    if (this.resourceMode === "auto") {
      const sample = await this.sampler.sample();
      if (this.active >= this.maxParallelLegs) {
        this.rejection = "maxParallelLegs";
        return undefined;
      }
      const available = {
        cpuCores: sample.availableCpuCores - this.hostHeadroom.cpuCores - this.reserved.cpuCores,
        memoryBytes: sample.availableMemoryBytes - this.hostHeadroom.memoryBytes - this.reserved.memoryBytes,
        diskBytes: sample.availableDiskBytes - this.hostHeadroom.diskBytes - this.reserved.diskBytes,
      };
      const fits = available.cpuCores >= this.perLegReserve.cpuCores
        && available.memoryBytes >= this.perLegReserve.memoryBytes
        && available.diskBytes >= this.perLegReserve.diskBytes;
      if (!fits) {
        this.rejection = `insufficient-resources:${JSON.stringify(available)}`;
        return undefined;
      }
    }

    this.active += 1;
    this.reserved = {
      cpuCores: this.reserved.cpuCores + this.perLegReserve.cpuCores,
      memoryBytes: this.reserved.memoryBytes + this.perLegReserve.memoryBytes,
      diskBytes: this.reserved.diskBytes + this.perLegReserve.diskBytes,
    };
    this.rejection = "acquired";
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.active -= 1;
        this.reserved = {
          cpuCores: this.reserved.cpuCores - this.perLegReserve.cpuCores,
          memoryBytes: this.reserved.memoryBytes - this.perLegReserve.memoryBytes,
          diskBytes: this.reserved.diskBytes - this.perLegReserve.diskBytes,
        };
      },
    };
  }
}
