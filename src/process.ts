import { spawn } from "node:child_process";
import nodeProcess from "node:process";

export interface ProcessOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export interface ProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  outputExceeded: boolean;
  spawnError?: Error;
}

export function runProcess(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({
        code: null,
        signal: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: true,
        outputExceeded: false,
      });
      return;
    }

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: nodeProcess.platform !== "win32",
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const maxOutputBytes = options.maxOutputBytes ?? 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let aborted = false;
    let outputExceeded = false;
    let spawnError: Error | undefined;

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

    const append = (current: string, chunk: Buffer, total: number) => {
      const remaining = Math.max(0, maxOutputBytes - total);
      return current + chunk.subarray(0, remaining).toString("utf8");
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      stdout = append(stdout, chunk, stdoutBytes - chunk.length);
      if (stdoutBytes > maxOutputBytes) {
        outputExceeded = true;
        kill();
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      stderr = append(stderr, chunk, stderrBytes - chunk.length);
      if (stderrBytes > maxOutputBytes) {
        outputExceeded = true;
        kill();
      }
    });
    child.once("error", (error) => {
      spawnError = error;
    });

    const timer = options.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          kill();
        }, options.timeoutMs);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.once("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        aborted: aborted || options.signal?.aborted === true,
        outputExceeded,
        spawnError,
      });
    });
  });
}
