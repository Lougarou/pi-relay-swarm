import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import nodeProcess from "node:process";
import { addUsage, emptyUsage, normalizeUsage } from "./usage.ts";
import type {
  LegRequest,
  LegResult,
  LegRunner,
  LegSessionInfo,
  PiLegConfig,
} from "./types.ts";

interface AssistantMessageLike {
  role?: string;
  stopReason?: string;
  errorMessage?: string;
  usage?: unknown;
  content?: Array<{ type?: string; text?: string }>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertSafeExtension(extensionPath: string): void {
  if (/^kcap([.-]|$)/i.test(path.basename(extensionPath))) {
    throw new Error("kcap extensions cannot be loaded inside relay legs");
  }
}

export function buildPiArguments(
  config: PiLegConfig,
  request: LegRequest,
  requiredExtensionPaths: readonly string[],
  resumeSessionFile?: string,
): string[] {
  const sessionKey = request.sessionKey ?? request.legId;
  const args = [
    "--mode", "json",
    "--print",
    "--offline",
    "--session-dir", request.sessionDirectory,
    "--name", `relay-${request.runId}-${sessionKey}`,
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-themes",
  ];
  if (resumeSessionFile) args.push("--session", resumeSessionFile);
  else args.push("--session-id", sessionKey);
  if (config.agentDir) args.push("--agent-dir", config.agentDir);
  if (config.model) args.push("--model", config.model);
  if (config.tools.length > 0) args.push("--tools", config.tools.join(","));
  else args.push("--no-tools");

  for (const extensionPath of [...requiredExtensionPaths, ...config.extensionPaths]) {
    assertSafeExtension(extensionPath);
    args.push("--extension", extensionPath);
  }
  args.push("--", request.prompt);
  return args;
}

async function findSessionFile(request: LegRequest): Promise<LegSessionInfo | undefined> {
  const names = (await fs.readdir(request.sessionDirectory))
    .filter((name) => name.endsWith(".jsonl"))
    .sort();
  if (names.length === 0) return undefined;
  const sessionKey = request.sessionKey ?? request.legId;
  const name = names.find((item) => item.includes(sessionKey)) ?? names[0];
  const sessionFile = path.join(request.sessionDirectory, name);
  const handle = await fs.open(sessionFile, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const firstLine = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/, 1)[0];
    const header = JSON.parse(firstLine) as { type?: string; id?: string };
    if (header.type !== "session") return undefined;
    return { sessionId: header.id ?? request.legId, sessionFile };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  } finally {
    await handle.close();
  }
}

function assistantText(message: AssistantMessageLike | undefined): string {
  return (message?.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .slice(0, 50_000);
}

export class PiJsonLegRunner implements LegRunner {
  private readonly config: PiLegConfig;
  private readonly requiredExtensionPaths: string[];

  constructor(config: PiLegConfig, requiredExtensionPaths: readonly string[] = []) {
    this.config = config;
    this.requiredExtensionPaths = [...requiredExtensionPaths];
  }

  async run(request: LegRequest, signal?: AbortSignal): Promise<LegResult> {
    const usage = emptyUsage();
    if (signal?.aborted) return { status: "aborted", output: "", usage };
    await fs.mkdir(request.sessionDirectory, { recursive: true });

    const resumeSession = request.preservedWorkspace
      ? await findSessionFile(request)
      : undefined;
    if (request.preservedWorkspace && !resumeSession) {
      return {
        status: "failed",
        output: "",
        usage,
        error: "Continuous leg has no existing Pi session to resume",
      };
    }

    const environment = Object.fromEntries(
      Object.entries(request.environment).filter(([key]) => !/^KCAP_/i.test(key)),
    );
    environment.PI_RELAY_LEG_ID = request.legId;
    environment.PI_RELAY_MAX_TURNS = String(this.config.maxTurns);
    if (this.config.maxCostUsd !== undefined) {
      environment.PI_RELAY_MAX_COST_USD = String(this.config.maxCostUsd);
    }

    const child = spawn(this.config.cliPath, buildPiArguments(
      this.config,
      request,
      this.requiredExtensionPaths,
      resumeSession?.sessionFile,
    ), {
      cwd: request.workspace,
      env: environment,
      detached: nodeProcess.platform !== "win32",
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let closed = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let spawnError: Error | undefined;
    let timedOut = false;
    let settledAborted = false;
    let limitReason: string | undefined;
    let lastAssistant: AssistantMessageLike | undefined;
    let stdoutBuffer = "";
    let stderr = "";

    const kill = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (nodeProcess.platform !== "win32" && child.pid) {
        try {
          nodeProcess.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // Fall back to the direct child if the process group is already gone.
        }
      }
      child.kill("SIGKILL");
    };

    const closePromise = new Promise<void>((resolve) => {
      child.once("error", (error) => {
        spawnError = error;
      });
      child.once("close", (code, terminationSignal) => {
        exitCode = code;
        exitSignal = terminationSignal;
        closed = true;
        resolve();
      });
    });

    const handleLine = (line: string) => {
      if (!line.trim()) return;
      try {
        const event = JSON.parse(line) as {
          type?: string;
          aborted?: boolean;
          message?: AssistantMessageLike;
          entry?: { customType?: string; data?: { reason?: string } };
        };
        if (event.type === "message_end" && event.message?.role === "assistant") {
          lastAssistant = event.message;
          addUsage(usage, normalizeUsage(event.message.usage));
        } else if (event.type === "agent_settled") {
          settledAborted = event.aborted === true;
        } else if (event.type === "entry_appended" && event.entry?.customType === "relay-limit") {
          limitReason = event.entry.data?.reason ?? "leg-limit";
        }
      } catch {
        // Diagnostics do not belong on the JSONL stdout channel.
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      const lines = (stdoutBuffer + chunk.toString("utf8")).split("\n");
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line.endsWith("\r") ? line.slice(0, -1) : line);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-65_536);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, request.timeoutMs);
    const onAbort = () => kill();
    signal?.addEventListener("abort", onAbort, { once: true });

    let session: LegSessionInfo | undefined;
    let notified = false;
    let readyError: unknown;
    const notifyReady = async (info: LegSessionInfo) => {
      if (notified) return;
      notified = true;
      session = info;
      try {
        await request.onSessionReady?.(info);
      } catch (error) {
        readyError = error;
        kill();
      }
    };
    const watcher = (async () => {
      while (!closed && !readyError) {
        const info = await findSessionFile(request);
        if (info) {
          await notifyReady(info);
          return;
        }
        await delay(20);
      }
    })().catch((error) => {
      readyError = error;
      kill();
    });

    await closePromise;
    closed = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (stdoutBuffer) handleLine(stdoutBuffer);
    if (!session) {
      const info = await findSessionFile(request).catch(() => undefined);
      if (info) await notifyReady(info);
    }
    await watcher;

    const output = assistantText(lastAssistant);
    const stopReason = lastAssistant?.stopReason;
    const failure = (message: string): LegResult => ({
      status: "failed",
      session,
      output,
      usage,
      error: `${message}${stderr.trim() ? `: ${stderr.trim()}` : ""}`,
    });

    if (timedOut) return failure(`Leg timed out after ${request.timeoutMs}ms`);
    if (signal?.aborted) {
      return { status: "aborted", session, output, usage, error: "Leg aborted" };
    }
    if ((settledAborted || stopReason === "aborted") && !limitReason) {
      return { status: "aborted", session, output, usage, error: "Leg aborted" };
    }
    if (readyError) return failure(`Session setup failed: ${errorMessage(readyError)}`);
    if (spawnError) return failure(`Could not start Pi: ${spawnError.message}`);
    if (stopReason === "error") return failure(lastAssistant?.errorMessage ?? "Pi reported an error");
    if (stopReason === "length") return failure("Pi reached its output token limit");
    if (exitCode !== 0) return failure(`Pi exited with code ${exitCode ?? "unknown"} (${exitSignal ?? "no signal"})`);
    if (!lastAssistant) return failure("Pi produced no assistant message");
    return { status: "completed", session, output, usage };
  }
}
