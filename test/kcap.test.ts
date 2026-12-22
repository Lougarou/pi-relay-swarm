import assert from "node:assert/strict";
import test from "node:test";
import { KcapRecorder } from "../src/recording/kcap.ts";
import type { ProcessOptions, ProcessResult } from "../src/process.ts";
import type { LegRecord } from "../src/types.ts";

const record: LegRecord = {
  legId: "leg-1",
  status: "completed",
  candidateId: "candidate-1",
  workspace: "/tmp/work",
  session: { sessionId: "session-1", sessionFile: "/tmp/session.jsonl" },
  startedAt: "now",
};

function result(code = 0): ProcessResult {
  return {
    code,
    signal: null,
    stdout: "",
    stderr: code === 0 ? "" : "recording failed",
    timedOut: false,
    aborted: false,
    outputExceeded: false,
  };
}

test("kcap recording is host-side and never requests memory injection", async () => {
  const calls: Array<{ command: string; args: string[]; options: ProcessOptions }> = [];
  const recorder = new KcapRecorder({
    env: { KCAP_CONFIG_DIR: "/host/config" },
    execute: async (command, args, options) => {
      calls.push({ command, args, options });
      return result();
    },
  });
  await recorder.legStarted(record);
  await recorder.legFinished(record);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, "kcap");
  assert.ok(calls[0].args.includes("session-start"));
  assert.ok(calls[1].args.includes("session-end"));
  assert.ok(calls.every((call) => !call.args.includes("--memory-contract")));
  assert.equal(calls[0].options.env.KCAP_CONFIG_DIR, "/host/config");
});

test("kcap hook failures reach the orchestrator's recorder boundary", async () => {
  const recorder = new KcapRecorder({ execute: async () => result(1) });
  await assert.rejects(recorder.legStarted(record), /recording failed/);
});
