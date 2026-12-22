import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const extensionPath = path.join(projectRoot, "src", "index.ts");
const child = spawn("pi", [
  "--mode", "rpc",
  "--no-session",
  "--offline",
  "--no-extensions",
  "--no-mcp",
  "--extension", extensionPath,
], {
  cwd: projectRoot,
  shell: false,
  stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";
let stderr = "";
let settled = false;
const commands = new Promise<string[]>((resolve, reject) => {
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    reject(new Error(`Pi load smoke timed out: ${stderr}`));
  }, 15_000);

  child.stdout.on("data", (chunk: Buffer) => {
    const lines = (buffer + chunk.toString("utf8")).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const record = JSON.parse(line) as {
        type?: string;
        id?: string;
        command?: string;
        success?: boolean;
        error?: string;
        data?: { commands?: Array<{ name?: string }> };
      };
      if (record.type !== "response" || record.id !== "smoke" || settled) continue;
      settled = true;
      clearTimeout(timer);
      if (!record.success) {
        reject(new Error(record.error ?? "get_commands failed"));
        return;
      }
      resolve((record.data?.commands ?? []).map((command) => command.name ?? ""));
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-65_536);
  });
  child.once("error", (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.once("close", (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(new Error(`Pi exited before get_commands (code ${code}): ${stderr}`));
  });
});

try {
  child.stdin.write(`${JSON.stringify({ id: "smoke", type: "get_commands" })}\n`);
  const names = await commands;
  const expectedCommands = [
    "relay-run",
    "relay-swarm-run",
    "relay-continuous-run",
    "relay-status",
    "relay-stop",
  ];
  for (const expected of expectedCommands) {
    assert.ok(names.includes(expected), `Missing /${expected}; found ${names.join(", ")}`);
  }
  console.log(JSON.stringify({
    piLoaded: true,
    commands: expectedCommands,
    promptSent: false,
  }, null, 2));
} finally {
  child.stdin.end();
  const exit = new Promise<number | null>((resolve) => child.once("close", resolve));
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  const code = await exit;
  clearTimeout(timer);
  assert.equal(code, 0, stderr);
}
