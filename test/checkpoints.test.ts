import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { CheckpointStore } from "../src/checkpoints.ts";
import { tempDir } from "./helpers.ts";

test("only allowlisted artifact files cross a relay boundary", async (t) => {
  const root = await tempDir(t);
  const source = path.join(root, "source");
  const runs = path.join(root, "runs");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "value.txt"), "10\n");
  await fs.writeFile(path.join(source, "tuning.js"), "worker tooling\n");

  const store = new CheckpointStore(runs);
  const initial = await store.createCandidate({
    id: "initial",
    sourceWorkspace: source,
    artifactPaths: ["value.txt"],
    score: 10,
  });
  const firstWorkspace = path.join(runs, "leg-1");
  await store.materialize(initial, firstWorkspace);
  assert.equal(await fs.readFile(path.join(firstWorkspace, "value.txt"), "utf8"), "10\n");
  await assert.rejects(fs.stat(path.join(firstWorkspace, "tuning.js")));

  await fs.writeFile(path.join(firstWorkspace, "value.txt"), "7\n");
  await fs.writeFile(path.join(firstWorkspace, "tuning.js"), "new worker tooling\n");
  const next = await store.createCandidate({
    id: "leg-1",
    sourceWorkspace: firstWorkspace,
    artifactPaths: ["value.txt"],
    score: 7,
  });
  assert.notEqual(next.artifactHash, initial.artifactHash);

  const secondWorkspace = path.join(runs, "leg-2");
  await store.materialize(next, secondWorkspace);
  assert.equal(await fs.readFile(path.join(secondWorkspace, "value.txt"), "utf8"), "7\n");
  await assert.rejects(fs.stat(path.join(secondWorkspace, "tuning.js")));
});

test("checkpoint creation refuses symbolic links", async (t) => {
  const root = await tempDir(t);
  const source = path.join(root, "source");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "value.txt"), "10\n");
  await fs.symlink("value.txt", path.join(source, "link.txt"));

  const store = new CheckpointStore(path.join(root, "runs"));
  await assert.rejects(store.createCandidate({
    id: "initial",
    sourceWorkspace: source,
    artifactPaths: ["link.txt"],
  }), /Symbolic links are not allowed/);
});
