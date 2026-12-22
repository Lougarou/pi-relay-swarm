import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const root = path.join(projectRoot, ".relay", "install-smoke");
const project = path.join(root, "project");
await fs.rm(root, { recursive: true, force: true });
await fs.mkdir(project, { recursive: true });

const installed = spawnSync("pi", ["install", "--local", projectRoot], {
  cwd: project,
  encoding: "utf8",
  env: { ...process.env, KCAP_PI_PURE: "1" },
  timeout: 30_000,
});
assert.equal(installed.status, 0, `${installed.stdout}\n${installed.stderr}`);
const settingsPath = path.join(project, ".pi", "settings.json");
const settings = JSON.parse(await fs.readFile(settingsPath, "utf8")) as { packages: string[] };
assert.equal(settings.packages.length, 1);
assert.equal(path.resolve(path.dirname(settingsPath), settings.packages[0]), path.resolve(projectRoot));

const host = spawn("pi", [
  "--mode", "rpc",
  "--no-session",
  "--offline",
  "--approve",
  "--no-mcp",
], {
  cwd: project,
  env: { ...process.env, KCAP_PI_PURE: "1" },
  shell: false,
  stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";
let stderr = "";
let settled = false;
const commandsPromise = new Promise<string[]>((resolve, reject) => {
  const timer = setTimeout(() => {
    host.kill("SIGKILL");
    reject(new Error(`Install smoke timed out: ${stderr}`));
  }, 20_000);
  host.stdout.on("data", (chunk: Buffer) => {
    const lines = (buffer + chunk.toString("utf8")).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const record = JSON.parse(line) as any;
      if (record.type !== "response" || record.id !== "commands" || settled) continue;
      settled = true;
      clearTimeout(timer);
      if (!record.success) reject(new Error(record.error ?? "get_commands failed"));
      else resolve((record.data?.commands ?? []).map((command: any) => command.name));
    }
  });
  host.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-65_536);
  });
  host.once("error", reject);
  host.once("close", (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(new Error(`Pi exited before get_commands (code ${code}): ${stderr}`));
  });
});

try {
  host.stdin.write(`${JSON.stringify({ id: "commands", type: "get_commands" })}\n`);
  const names = await commandsPromise;
  const expected = [
    "relay-run",
    "relay-swarm-run",
    "relay-continuous-run",
    "relay-status",
    "relay-stop",
  ];
  for (const command of expected) assert.ok(names.includes(command), `Missing /${command}`);
  console.log(JSON.stringify({ installed: true, commands: expected, promptSent: false }, null, 2));
} finally {
  host.stdin.end();
  const exit = new Promise<number | null>((resolve) => host.once("close", resolve));
  const timer = setTimeout(() => host.kill("SIGKILL"), 5_000);
  const code = await exit;
  clearTimeout(timer);
  assert.equal(code, 0, stderr);
  await fs.rm(root, { recursive: true, force: true });
}
