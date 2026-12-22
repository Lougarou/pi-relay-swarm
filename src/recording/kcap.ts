import path from "node:path";
import { runProcess, type ProcessOptions, type ProcessResult } from "../process.ts";
import type { LegRecord, Recorder } from "../types.ts";

interface KcapRecorderOptions {
  kcapPath?: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  execute?: (command: string, args: string[], options: ProcessOptions) => Promise<ProcessResult>;
}

export class KcapRecorder implements Recorder {
  private readonly kcapPath: string;
  private readonly cwd?: string;
  private readonly env: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly execute: (command: string, args: string[], options: ProcessOptions) => Promise<ProcessResult>;

  constructor(options: KcapRecorderOptions = {}) {
    this.kcapPath = options.kcapPath ?? "kcap";
    this.cwd = options.cwd;
    this.env = options.env ?? Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.execute = options.execute ?? runProcess;
  }

  async legStarted(record: LegRecord): Promise<void> {
    await this.hook("session-start", record);
  }

  async legFinished(record: LegRecord): Promise<void> {
    await this.hook("session-end", record);
  }

  private async hook(event: "session-start" | "session-end", record: LegRecord): Promise<void> {
    if (!record.session) throw new Error(`Cannot record ${record.legId} without a session file`);
    const cwd = this.cwd ?? record.workspace ?? path.dirname(record.session.sessionFile);
    const args = [
      "hook",
      "--pi",
      "--event", event,
      "--file", record.session.sessionFile,
      "--cwd", cwd,
      "--reason", event === "session-start" ? "startup" : "quit",
    ];
    const result = await this.execute(this.kcapPath, args, {
      cwd,
      env: this.env,
      timeoutMs: this.timeoutMs,
    });
    if (result.spawnError) throw result.spawnError;
    if (result.timedOut) throw new Error(`kcap ${event} timed out for ${record.legId}`);
    if (result.code !== 0) {
      throw new Error(`kcap ${event} exited with code ${result.code}: ${result.stderr.trim()}`);
    }
  }
}
