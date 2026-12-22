import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const root = path.join(projectRoot, ".relay", "extension-smoke");
const source = path.join(root, "source");
const runs = path.join(root, "runs");
const eventLog = path.join(root, "leg-events.jsonl");
const fakePi = path.join(root, "fake-pi.mjs");
const evaluator = path.join(root, "score.mjs");
const configPath = path.join(root, "config.json");

await fs.rm(root, { recursive: true, force: true });
await fs.mkdir(source, { recursive: true });
await fs.writeFile(path.join(source, "value.txt"), "10\n");
await fs.writeFile(evaluator, `
  import fs from "node:fs";
  console.log(JSON.stringify({ score: Number(fs.readFileSync("value.txt", "utf8")) }));
`);
await fs.writeFile(fakePi, `#!/usr/bin/env node
  import fs from "node:fs";
  import path from "node:path";
  const args = process.argv.slice(2);
  const sessionDir = args[args.indexOf("--session-dir") + 1];
  const sessionId = args[args.indexOf("--session-id") + 1];
  const policyPath = path.join(process.cwd(), "policy.json");
  const policyAtStart = fs.existsSync(policyPath);
  const kcap = Object.keys(process.env).filter((key) => key.startsWith("KCAP_"));
  const log = (type, extra = {}) => fs.appendFileSync(process.env.FAKE_PI_LOG, JSON.stringify({
    type, legId: sessionId, time: Date.now(), pid: process.pid, policyAtStart, kcap, ...extra,
  }) + "\\n");
  log("start");
  const header = { type: "session", version: 3, id: sessionId, cwd: process.cwd() };
  const sessionFile = path.join(sessionDir, Date.now() + "_" + sessionId + ".jsonl");
  fs.writeFileSync(sessionFile, JSON.stringify(header) + "\\n");
  process.stdout.write(JSON.stringify(header) + "\\n");
  setTimeout(() => {
    const valuePath = path.join(process.cwd(), "value.txt");
    const value = Number(fs.readFileSync(valuePath, "utf8"));
    fs.writeFileSync(valuePath, String(value - 1) + "\\n");
    fs.writeFileSync(policyPath, "worker only\\n");
    const message = { role: "assistant", stopReason: "end", content: [{ type: "text", text: "value " + (value - 1) }] };
    fs.appendFileSync(sessionFile, JSON.stringify({ type: "message", message }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "message_end", message }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\\n");
    log("end", { value: value - 1 });
    process.exit(0);
  }, 150);
`);
await fs.chmod(fakePi, 0o755);
await fs.writeFile(configPath, `${JSON.stringify({
  objective: "Decrement value.txt with three isolated workers",
  sourceWorkspace: source,
  runDirectory: runs,
  artifactPaths: ["value.txt"],
  evaluator: {
    command: process.execPath,
    args: [evaluator],
    timeoutMs: 2_000,
    lowerIsBetter: true,
  },
  targetScore: 0,
  maxParallelLegs: 3,
  maxTotalLegs: 6,
  legTimeoutMs: 5_000,
  resourceMode: "manual",
  reviewer: "deterministic",
  recorder: "null",
  environmentAllowlist: ["FAKE_PI_LOG"],
  pi: {
    cliPath: fakePi,
    tools: [],
    extensionPaths: [],
    maxTurns: 2,
  },
}, null, 2)}\n`);

const previousKcap = process.env.KCAP_TOKEN;
const previousFakeLog = process.env.FAKE_PI_LOG;
process.env.KCAP_TOKEN = "extension-smoke-secret";
process.env.FAKE_PI_LOG = eventLog;
const host = spawn("pi", [
  "--mode", "rpc",
  "--no-session",
  "--offline",
  "--no-extensions",
  "--no-mcp",
  "--extension", path.join(projectRoot, "src", "index.ts"),
], {
  cwd: projectRoot,
  env: process.env,
  shell: false,
  stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";
let stderr = "";
let settled = false;
const summaryPromise = new Promise<any>((resolve, reject) => {
  const timer = setTimeout(() => {
    host.kill("SIGKILL");
    reject(new Error(`Swarm smoke timed out: ${stderr}`));
  }, 60_000);
  host.stdout.on("data", (chunk: Buffer) => {
    const lines = (buffer + chunk.toString("utf8")).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const record = JSON.parse(line) as any;
      if (record.type === "extension_error") {
        settled = true;
        clearTimeout(timer);
        reject(new Error(record.error ?? "Pi extension error"));
        return;
      }
      if (record.type === "response" && record.id === "run" && record.success === false) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(record.error ?? "relay-swarm-run was rejected"));
        return;
      }
      if (record.type === "entry_appended" && record.entry?.customType === "relay-run" && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(record.entry.data);
      }
    }
  });
  host.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-65_536);
  });
  host.once("error", (error) => {
    settled = true;
    clearTimeout(timer);
    reject(error);
  });
  host.once("close", (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(new Error(`Pi exited before the run completed (code ${code}): ${stderr}`));
  });
});

try {
  host.stdin.write(`${JSON.stringify({
    id: "run",
    type: "prompt",
    message: `/relay-swarm-run ${configPath}`,
  })}\n`);
  const summary = await summaryPromise;
  assert.equal(summary.status, "completed", JSON.stringify(summary));
  assert.equal(summary.mode, "swarm-relay");
  assert.equal(summary.swarmSize, 3);
  assert.equal(summary.legs, 6);
  assert.equal(summary.stopReason, "max-total-legs");
  assert.ok(summary.bestScore < 10);

  const events = (await fs.readFile(eventLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const starts = events.filter((event) => event.type === "start");
  const ends = events.filter((event) => event.type === "end");
  assert.equal(starts.length, 6);
  assert.equal(ends.length, 6);
  assert.equal(new Set(starts.map((event) => event.legId)).size, 6);
  assert.ok(events.every((event) => event.policyAtStart === false), "worker policy crossed a relay boundary");
  assert.ok(events.every((event) => event.kcap.length === 0), "kcap environment reached a worker");

  let active = 0;
  let maxActive = 0;
  for (const event of events) {
    active += event.type === "start" ? 1 : -1;
    maxActive = Math.max(maxActive, active);
  }
  assert.equal(maxActive, 3, `expected three overlapping workers, got ${maxActive}`);
  assert.equal(active, 0);

  console.log(JSON.stringify({
    extensionRun: summary.status,
    mode: summary.mode,
    legs: summary.legs,
    swarmSize: summary.swarmSize,
    maxActive,
    cleanHandoff: true,
    kcapLeaks: 0,
    bestScore: summary.bestScore,
    manifest: path.join(summary.runDirectory, "manifest.json"),
    modelBackedLegs: false,
  }, null, 2));
} finally {
  host.stdin.end();
  const exit = new Promise<number | null>((resolve) => host.once("close", resolve));
  const timer = setTimeout(() => host.kill("SIGKILL"), 5_000);
  const code = await exit;
  clearTimeout(timer);
  if (previousKcap === undefined) delete process.env.KCAP_TOKEN;
  else process.env.KCAP_TOKEN = previousKcap;
  if (previousFakeLog === undefined) delete process.env.FAKE_PI_LOG;
  else process.env.FAKE_PI_LOG = previousFakeLog;
  assert.equal(code, 0, stderr);
}
