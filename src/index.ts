import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { parseRelayConfig } from "./config.ts";
import { CommandEvaluator } from "./evaluator.ts";
import { createRelayRunner, type RelayRunMode } from "./factory.ts";
import { ManifestStore } from "./manifest.ts";
import { ModelReviewer } from "./model-reviewer.ts";
import { PiJsonLegRunner } from "./pi-leg-runner.ts";
import { KcapRecorder } from "./recording/kcap.ts";
import { NullRecorder } from "./recording/recorders.ts";
import { DeterministicReviewer } from "./reviewer.ts";
import { NodeResourceSampler } from "./resources/system.ts";

const LEG_LIMITS_EXTENSION = fileURLToPath(new URL("./leg-limits.ts", import.meta.url));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function (pi: ExtensionAPI) {
  let active: { controller: AbortController; configPath: string; mode: RelayRunMode } | undefined;
  let lastRun: { directory: string; mode: RelayRunMode } | undefined;

  const startRun = async (mode: RelayRunMode, args: string, ctx: ExtensionCommandContext) => {
    if (active) {
      ctx.ui.notify(`A relay run is already active (${active.mode})`, "warning");
      return;
    }
    if (!args.trim()) {
      ctx.ui.notify("Usage: /relay-run, /relay-swarm-run, or /relay-continuous-run <config.json>", "error");
      return;
    }

    const configPath = path.resolve(ctx.cwd, args.trim());
    const controller = new AbortController();
    active = { controller, configPath, mode };
    ctx.ui.setStatus("pi-relay-swarm", `starting ${mode}`);

    try {
      const raw = JSON.parse(await fs.readFile(configPath, "utf8")) as unknown;
      const config = parseRelayConfig(raw, path.dirname(configPath));
      await fs.mkdir(config.runDirectory, { recursive: true });
      if (config.reviewer === "model" && !ctx.model) {
        throw new Error("Model review requires an active Pi model");
      }

      const reviewer = config.reviewer === "model"
        ? new ModelReviewer(ctx.modelRegistry as any, ctx.model!, {
            signal: controller.signal,
            onUsage: (usage) => pi.appendUsage({
              kind: "relay-reviewer",
              provider: ctx.model!.provider,
              model: ctx.model!.id,
              usage: usage as any,
              note: "relay-reviewer",
            }),
          })
        : new DeterministicReviewer();
      const recorder = config.recorder === "kcap"
        ? new KcapRecorder({ kcapPath: config.kcapPath })
        : new NullRecorder();
      const orchestrator = createRelayRunner(mode, config, {
        legRunner: new PiJsonLegRunner(config.pi, [LEG_LIMITS_EXTENSION]),
        evaluator: new CommandEvaluator(config.evaluator, config.environmentAllowlist),
        reviewer,
        recorder,
        sampler: new NodeResourceSampler(config.runDirectory),
      });

      ctx.ui.setStatus("pi-relay-swarm", `${mode}: ${path.basename(configPath)}`);
      const summary = await orchestrator.run(controller.signal);
      lastRun = { directory: summary.runDirectory, mode };
      pi.appendEntry("relay-run", { ...summary, mode });
      const workers = summary.swarmSize === undefined ? "" : `, ${summary.swarmSize} workers`;
      const message = `Relay ${summary.status}${workers}: ${summary.legs} legs, best score ${summary.bestScore ?? "unknown"} (${summary.stopReason})`;
      ctx.ui.notify(message, summary.status === "completed" ? "info" : summary.status === "aborted" ? "warning" : "error");
    } catch (error) {
      const message = errorMessage(error);
      pi.appendEntry("relay-run", { status: "failed", error: message, configPath, mode });
      ctx.ui.notify(`Relay failed: ${message}`, "error");
    } finally {
      active = undefined;
      ctx.ui.setStatus("pi-relay-swarm", undefined);
    }
  };

  const runCommands: Array<{ name: string; mode: RelayRunMode; description: string }> = [
    {
      name: "relay-run",
      mode: "serial-relay",
      description: "Run a serial artifact-only relay: /relay-run <config.json>",
    },
    {
      name: "relay-swarm-run",
      mode: "swarm-relay",
      description: "Run a shared-checkpoint relay swarm (maxParallelLegs >= 2): /relay-swarm-run <config.json>",
    },
    {
      name: "relay-continuous-run",
      mode: "swarm-continuous",
      description: "Run a shared continuous control (recorder null, maxParallelLegs >= 2): /relay-continuous-run <config.json>",
    },
  ];
  for (const command of runCommands) {
    pi.registerCommand(command.name, {
      description: command.description,
      handler: (args, ctx) => startRun(command.mode, args, ctx),
    });
  }

  pi.registerCommand("relay-stop", {
    description: "Abort the active relay or swarm run",
    handler: async (_args, ctx) => {
      if (!active) {
        ctx.ui.notify("No relay run is active", "info");
        return;
      }
      active.controller.abort();
      ctx.ui.notify(`Abort requested for ${active.mode}`, "warning");
    },
  });

  pi.registerCommand("relay-status", {
    description: "Show the active or most recent relay or swarm run",
    handler: async (_args, ctx) => {
      if (active) {
        ctx.ui.notify(`Relay running (${active.mode}): ${active.configPath}`, "info");
        return;
      }
      if (!lastRun) {
        ctx.ui.notify("No relay run in this Pi session", "info");
        return;
      }
      const manifest = await new ManifestStore(lastRun.directory).read();
      const workers = manifest.swarmSize === undefined ? "" : `, ${manifest.swarmSize} workers`;
      ctx.ui.notify(
        `${lastRun.mode} ${manifest.status}${workers}: ${manifest.legs.length} legs, best score ${manifest.bestCandidate?.score ?? "unknown"}`,
        "info",
      );
    },
  });

  pi.on("session_shutdown", () => {
    active?.controller.abort();
  });
}
