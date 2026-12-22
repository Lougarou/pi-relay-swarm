import assert from "node:assert/strict";
import test from "node:test";
import { parseRelayConfig } from "../src/config.ts";
import { ResourceScheduler } from "../src/resources/scheduler.ts";
import type { ResourceSample } from "../src/types.ts";
import { tempDir, validConfig } from "./helpers.ts";

const ample: ResourceSample = {
  availableCpuCores: 64,
  availableMemoryBytes: 1024 ** 3,
  availableDiskBytes: 1024 ** 4,
};

test("manual admission enforces the hard parallel cap and idempotent release", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.maxParallelLegs = 2;
  const config = parseRelayConfig(raw, root);
  const scheduler = new ResourceScheduler(config, { sample: async () => ample });

  const first = await scheduler.tryAcquire();
  const second = await scheduler.tryAcquire();
  assert.ok(first);
  assert.ok(second);
  assert.equal(await scheduler.tryAcquire(), undefined);
  assert.equal(scheduler.lastRejection, "maxParallelLegs");
  assert.equal(scheduler.activeLegs, 2);

  first.release();
  first.release();
  assert.equal(scheduler.activeLegs, 1);
  assert.ok(await scheduler.tryAcquire());
  second.release();
});

test("auto admission queues until resources are available", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.resourceMode = "auto";
  raw.resourcePollIntervalMs = 1;
  raw.perLegReserve = { cpuCores: 1, memoryBytes: 1000, diskBytes: 1000 };
  const config = parseRelayConfig(raw, root);
  const samples = [
    { availableCpuCores: 0, availableMemoryBytes: 0, availableDiskBytes: 0 },
    ample,
  ];
  const scheduler = new ResourceScheduler(config, {
    sample: async () => samples.shift() ?? ample,
  });

  const lease = await scheduler.acquire();
  assert.equal(scheduler.activeLegs, 1);
  lease.release();
  assert.equal(scheduler.activeLegs, 0);
});

test("auto admission includes existing reservations", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.resourceMode = "auto";
  raw.maxParallelLegs = 2;
  raw.perLegReserve = { cpuCores: 1, memoryBytes: 1000, diskBytes: 1000 };
  const config = parseRelayConfig(raw, root);
  const scheduler = new ResourceScheduler(config, {
    sample: async () => ({
      availableCpuCores: 1.5,
      availableMemoryBytes: 5000,
      availableDiskBytes: 5000,
    }),
  });

  const first = await scheduler.tryAcquire();
  assert.ok(first);
  assert.equal(await scheduler.tryAcquire(), undefined);
  assert.match(scheduler.lastRejection, /insufficient-resources/);
  first.release();
  assert.ok(await scheduler.tryAcquire());
});

test("waiting for resources can be aborted", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.resourceMode = "auto";
  raw.resourcePollIntervalMs = 1;
  raw.perLegReserve = { cpuCores: 1, memoryBytes: 1000, diskBytes: 1000 };
  const config = parseRelayConfig(raw, root);
  const scheduler = new ResourceScheduler(config, {
    sample: async () => ({ availableCpuCores: 0, availableMemoryBytes: 0, availableDiskBytes: 0 }),
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(scheduler.acquire(controller.signal), { name: "AbortError" });
});
