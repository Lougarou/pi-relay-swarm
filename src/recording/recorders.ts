import type { LegRecord, Recorder } from "../types.ts";

export class NullRecorder implements Recorder {
  async legStarted(_record: LegRecord): Promise<void> {}
  async legFinished(_record: LegRecord): Promise<void> {}
}

export class MemoryRecorder implements Recorder {
  readonly started: LegRecord[] = [];
  readonly finished: LegRecord[] = [];

  async legStarted(record: LegRecord): Promise<void> {
    this.started.push(structuredClone(record));
  }

  async legFinished(record: LegRecord): Promise<void> {
    this.finished.push(structuredClone(record));
  }
}
