import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { buildPiArguments, PiJsonLegRunner } from "../src/pi-leg-runner.ts";
import type { LegRequest, PiLegConfig } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

function request(root: string, cliPath: string): { config: PiLegConfig; request: LegRequest } {
  const config: PiLegConfig = {
    cliPath,
    tools: ["read", "bash"],
    extensionPaths: ["/host/worker.ts"],
    maxTurns: 3,
  };
  return {
    config,
    request: {
      runId: "11111111-1111-4111-8111-111111111111",
      legId: "22222222-2222-4222-8222-222222222222",
      candidate: { id: "initial", artifactHash: "abc", createdAt: "now", files: [] },
      workspace: root,
      sessionDirectory: path.join(root, "sessions"),
      prompt: "Improve the artifact",
      timeoutMs: 2_000,
      environment: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        FAKE_PI_CAPTURE: path.join(root, "capture.json"),
        KCAP_TOKEN: "must-not-leak",
      },
    },
  };
}

test("Pi leg arguments are isolated and persistent", async (t) => {
  const root = await tempDir(t);
  const { config, request: legRequest } = request(root, "pi");
  const args = buildPiArguments(config, legRequest, ["/host/leg-limits.ts"]);
  assert.ok(args.includes("--no-extensions"));
  assert.ok(args.includes("--no-mcp"));
  assert.ok(args.includes("--session-dir"));
  assert.ok(args.includes("--session-id"));
  assert.ok(args.includes("/host/leg-limits.ts"));
  assert.ok(args.includes("/host/worker.ts"));
  assert.equal(args.at(-1), legRequest.prompt);
  assert.throws(() => buildPiArguments(config, legRequest, ["/host/kcap.ts"]), /cannot be loaded/);
});

test("continuous legs resume a named session while relay legs use fresh ids", async (t) => {
  const root = await tempDir(t);
  const { config, request: legRequest } = request(root, "pi");
  legRequest.sessionKey = "worker-1";
  legRequest.preservedWorkspace = false;
  const first = buildPiArguments(config, legRequest, []);
  assert.equal(first[first.indexOf("--session-id") + 1], "worker-1");

  legRequest.preservedWorkspace = true;
  const resumed = buildPiArguments(config, legRequest, [], "/tmp/worker-1.jsonl");
  assert.equal(resumed[resumed.indexOf("--session") + 1], "/tmp/worker-1.jsonl");
  assert.equal(resumed.includes("--session-id"), false);
});

test("JSON leg runner discovers sessions and scrubs kcap at spawn", async (t) => {
  const root = await tempDir(t);
  const cliPath = path.join(root, "fake-pi.mjs");
  await fs.writeFile(cliPath, `#!/usr/bin/env node
    import fs from "node:fs";
    import path from "node:path";
    const args = process.argv.slice(2);
    const sessionDir = args[args.indexOf("--session-dir") + 1];
    const sessionId = args[args.indexOf("--session-id") + 1];
    fs.writeFileSync(process.env.FAKE_PI_CAPTURE, JSON.stringify({ args, env: process.env }));
    const header = { type: "session", version: 3, id: sessionId, cwd: process.cwd() };
    const sessionFile = path.join(sessionDir, Date.now() + "_" + sessionId + ".jsonl");
    fs.writeFileSync(sessionFile, JSON.stringify(header) + "\\n");
    process.stdout.write(JSON.stringify(header) + "\\n");
    setTimeout(() => {
      const message = { role: "assistant", stopReason: "end", content: [{ type: "text", text: "fake pi done" }] };
      fs.appendFileSync(sessionFile, JSON.stringify({ type: "message", message }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "message_end", message }) + "\\n");
    }, 40);
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\\n");
      process.exit(0);
    }, 100);
  `);
  await fs.chmod(cliPath, 0o755);
  const { config, request: legRequest } = request(root, cliPath);
  let ready = false;
  legRequest.onSessionReady = async () => { ready = true; };

  const result = await new PiJsonLegRunner(config, ["/host/leg-limits.ts"]).run(legRequest);
  assert.equal(result.status, "completed", result.error);
  assert.equal(result.output, "fake pi done");
  assert.ok(result.session?.sessionFile.endsWith(".jsonl"));
  assert.equal(ready, true);

  const capture = JSON.parse(await fs.readFile(path.join(root, "capture.json"), "utf8"));
  assert.equal(capture.env.KCAP_TOKEN, undefined);
  assert.equal(capture.env.PI_RELAY_MAX_TURNS, "3");
  assert.ok(capture.args.includes("--no-extensions"));
  assert.ok(capture.args.includes("/host/leg-limits.ts"));
});

test("continuous runner resumes the same session file in a new process", async (t) => {
  const root = await tempDir(t);
  const cliPath = path.join(root, "resume-pi.mjs");
  await fs.writeFile(cliPath, `#!/usr/bin/env node
    import fs from "node:fs";
    import path from "node:path";
    const args = process.argv.slice(2);
    const resumeIndex = args.indexOf("--session");
    const resumed = resumeIndex >= 0;
    const sessionDir = args[args.indexOf("--session-dir") + 1];
    const sessionId = resumed
      ? JSON.parse(fs.readFileSync(args[resumeIndex + 1], "utf8").split("\\n")[0]).id
      : args[args.indexOf("--session-id") + 1];
    const sessionFile = resumed
      ? args[resumeIndex + 1]
      : path.join(sessionDir, Date.now() + "_" + sessionId + ".jsonl");
    fs.writeFileSync(process.env.FAKE_PI_CAPTURE, JSON.stringify({ args, resumed, sessionFile }));
    const header = { type: "session", version: 3, id: sessionId, cwd: process.cwd() };
    if (!resumed) {
      fs.writeFileSync(sessionFile, JSON.stringify(header) + "\\n");
      process.stdout.write(JSON.stringify(header) + "\\n");
    }
    const message = { role: "assistant", stopReason: "end", content: [{ type: "text", text: "ok" }] };
    fs.appendFileSync(sessionFile, JSON.stringify({ type: "message", message }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "message_end", message }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\\n");
  `);
  await fs.chmod(cliPath, 0o755);
  const { config, request: legRequest } = request(root, cliPath);
  legRequest.sessionKey = "worker-1";
  legRequest.continuousWorker = true;
  legRequest.workerLegNumber = 1;
  legRequest.preservedWorkspace = false;
  legRequest.environment.FAKE_PI_CAPTURE = path.join(root, "first.json");
  const runner = new PiJsonLegRunner(config);
  const first = await runner.run(legRequest);
  assert.equal(first.status, "completed", first.error);

  legRequest.legId = "33333333-3333-4333-8333-333333333333";
  legRequest.workerLegNumber = 2;
  legRequest.preservedWorkspace = true;
  legRequest.environment.FAKE_PI_CAPTURE = path.join(root, "resumed.json");
  const second = await runner.run(legRequest);
  assert.equal(second.status, "completed", second.error);
  assert.equal(second.session?.sessionFile, first.session?.sessionFile);

  const capture = JSON.parse(await fs.readFile(path.join(root, "resumed.json"), "utf8"));
  assert.equal(capture.resumed, true);
  assert.equal(capture.args[capture.args.indexOf("--session") + 1], first.session?.sessionFile);
  const lines = (await fs.readFile(first.session!.sessionFile, "utf8")).trim().split("\n");
  assert.equal(lines.length, 3);
});

test("JSON leg runner aggregates assistant token usage and cost", async (t) => {
  const root = await tempDir(t);
  const cliPath = path.join(root, "usage-pi.mjs");
  await fs.writeFile(cliPath, `#!/usr/bin/env node
    import fs from "node:fs";
    import path from "node:path";
    const args = process.argv.slice(2);
    const sessionDir = args[args.indexOf("--session-dir") + 1];
    const sessionId = args[args.indexOf("--session-id") + 1];
    const header = { type: "session", version: 3, id: sessionId, cwd: process.cwd() };
    const sessionFile = path.join(sessionDir, sessionId + ".jsonl");
    fs.writeFileSync(sessionFile, JSON.stringify(header) + "\\n");
    process.stdout.write(JSON.stringify(header) + "\\n");
    const first = {
      role: "assistant",
      stopReason: "end",
      content: [{ type: "text", text: "first" }],
      usage: {
        input: 100, output: 20, cacheRead: 10, cacheWrite: 5, totalTokens: 135,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0033 },
      },
    };
    const second = {
      role: "assistant",
      stopReason: "end",
      content: [{ type: "text", text: "usage done" }],
      usage: {
        input: 150, output: 30, cacheRead: 20, cacheWrite: 0, totalTokens: 200,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0042 },
      },
    };
    for (const message of [first, second]) {
      fs.appendFileSync(sessionFile, JSON.stringify({ type: "message", message }) + "\\n");
      process.stdout.write(JSON.stringify({ type: "message_end", message }) + "\\n");
    }
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\\n");
  `);
  await fs.chmod(cliPath, 0o755);
  const { config, request: legRequest } = request(root, cliPath);
  const result = await new PiJsonLegRunner(config).run(legRequest);
  assert.equal(result.status, "completed", result.error);
  assert.equal(result.usage?.input, 250);
  assert.equal(result.usage?.output, 50);
  assert.equal(result.usage?.cacheRead, 30);
  assert.equal(result.usage?.cacheWrite, 5);
  assert.equal(result.usage?.totalTokens, 335);
  assert.ok(Math.abs((result.usage?.costUsd ?? 0) - 0.0075) < 1e-12);
});

test("JSON leg runner enforces wall-clock timeouts", async (t) => {
  const root = await tempDir(t);
  const cliPath = path.join(root, "slow-pi.mjs");
  await fs.writeFile(cliPath, "#!/usr/bin/env node\nsetTimeout(() => {}, 10_000);\n");
  await fs.chmod(cliPath, 0o755);
  const { config, request: legRequest } = request(root, cliPath);
  legRequest.timeoutMs = 30;
  const result = await new PiJsonLegRunner(config).run(legRequest);
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /timed out/);
});

test("a leg-limit termination remains an evaluable completed leg", async (t) => {
  const root = await tempDir(t);
  const cliPath = path.join(root, "limited-pi.mjs");
  await fs.writeFile(cliPath, `#!/usr/bin/env node
    import fs from "node:fs";
    import path from "node:path";
    const args = process.argv.slice(2);
    const sessionDir = args[args.indexOf("--session-dir") + 1];
    const sessionId = args[args.indexOf("--session-id") + 1];
    const header = { type: "session", version: 3, id: sessionId, cwd: process.cwd() };
    fs.writeFileSync(path.join(sessionDir, sessionId + ".jsonl"), JSON.stringify(header) + "\\n");
    process.stdout.write(JSON.stringify(header) + "\\n");
    const message = { role: "assistant", stopReason: "end", content: [{ type: "text", text: "checkpoint" }] };
    process.stdout.write(JSON.stringify({ type: "message_end", message }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "entry_appended", entry: { customType: "relay-limit", data: { reason: "max-turns:1" } } }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: true }) + "\\n");
  `);
  await fs.chmod(cliPath, 0o755);
  const { config, request: legRequest } = request(root, cliPath);
  const result = await new PiJsonLegRunner(config).run(legRequest);
  assert.equal(result.status, "completed", result.error);
  assert.equal(result.output, "checkpoint");
});
