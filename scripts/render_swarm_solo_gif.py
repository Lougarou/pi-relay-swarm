#!/usr/bin/env python3
"""Render the swarm-versus-solo README animation with ImageMagick.

With --raw, extract mean curves from the confirmation payload and refresh the
tracked derived JSON. Without --raw, regenerate the GIF from that derived JSON.
No third-party Python packages are required.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DERIVED = ROOT / "docs" / "assets" / "swarm-solo-curves.json"
DEFAULT_OUTPUT = ROOT / "docs" / "assets" / "swarm-vs-solo.gif"
DEFAULT_RAW = ROOT / ".relay" / "experiments" / "swarm-solo" / "results.json"
FONT = "Liberation-Sans"
WIDTH = 640
HEIGHT = 420
PLOT_LEFT = 70
PLOT_RIGHT = 600
PLOT_TOP = 80
PLOT_BOTTOM = 330
BUDGET = 24
START_COST = 8
PLOT_Y_MIN = 0.0
PLOT_Y_MAX = 0.25
MODES = {
    "solo-relay": {"label": "Solo", "color": "#2563eb"},
    "swarm-relay": {"label": "Swarm", "color": "#ea580c"},
}


def run(command: list[str]) -> None:
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"Command failed: {' '.join(command)}\n{result.stderr}")


def normalized_curve(result: dict, initial_score: float, target: float, budget: int) -> list[float]:
    initial_distance = initial_score - target
    if initial_distance <= 0:
        raise ValueError("Initial score must be above target")
    scores = result["scores"]
    best = initial_score
    curve = [1.0]
    for cost in range(1, budget + 1):
        if cost <= len(scores):
            best = min(best, scores[cost - 1])
        curve.append(max(0.0, best - target) / initial_distance)
    return curve


def auc(curve: list[float]) -> float:
    area = 0.0
    for index in range(1, len(curve)):
        area += (curve[index - 1] + curve[index]) / 2
    return area / (len(curve) - 1)


def extract(raw_path: Path) -> dict:
    raw = json.loads(raw_path.read_text())
    criteria = raw["criteria"]
    budget = criteria["evaluationBudget"]
    initial_score = criteria["initialScore"]
    target = criteria["targetScore"]
    modes = {}
    for mode, presentation in MODES.items():
        results = [row for row in raw["results"] if row["mode"] == mode]
        if not results:
            raise ValueError(f"No results for {mode}")
        curves = [normalized_curve(row, initial_score, target, budget) for row in results]
        mean_curve = [sum(values) / len(values) for values in zip(*curves)]
        expected_auc = raw["aggregates"][mode]["meanNormalizedAuc"]
        actual_auc = auc(mean_curve)
        if not math.isclose(actual_auc, expected_auc, rel_tol=0, abs_tol=1e-9):
            raise ValueError(f"AUC mismatch for {mode}: {actual_auc} != {expected_auc}")
        modes[mode] = {
            **presentation,
            "meanNormalizedDistance": mean_curve,
            "meanNormalizedAuc": expected_auc,
            "successRate": raw["aggregates"][mode]["successRate"],
        }
    return {
        "protocolSha256": criteria["protocolSha256"],
        "trials": criteria["trials"],
        "seedBase": criteria["seedBase"],
        "seedEnd": criteria["seedEnd"],
        "evaluationBudget": budget,
        "initialScore": initial_score,
        "targetScore": target,
        "description": "Mean normalized distance across every confirmation trial; no selected run.",
        "modes": modes,
    }


def x_for(cost: int) -> float:
    return PLOT_LEFT + ((cost - START_COST) / (BUDGET - START_COST)) * (PLOT_RIGHT - PLOT_LEFT)


def y_for(value: float) -> float:
    clamped = max(PLOT_Y_MIN, min(PLOT_Y_MAX, value))
    fraction = (clamped - PLOT_Y_MIN) / (PLOT_Y_MAX - PLOT_Y_MIN)
    return PLOT_BOTTOM - fraction * (PLOT_BOTTOM - PLOT_TOP)


def add_text(command: list[str], x: int, y: int, text: str, size: int, color: str) -> None:
    command.extend([
        "-font", FONT,
        "-fill", color,
        "-stroke", "none",
        "-pointsize", str(size),
        "-annotate", f"+{x}+{y}", text,
    ])


def add_primitive(command: list[str], primitive: str, stroke: str, fill: str, width: int = 1) -> None:
    command.extend([
        "-stroke", stroke,
        "-fill", fill,
        "-strokewidth", str(width),
        "-draw", primitive,
    ])


def render_frame(data: dict, cost: int, destination: Path) -> None:
    command = ["magick", "-size", f"{WIDTH}x{HEIGHT}", "xc:white"]
    solo = data["modes"]["solo-relay"]
    swarm = data["modes"]["swarm-relay"]
    add_text(command, 28, 32, "Swarm vs solo relay - mean progress (zoomed)", 20, "#172033")
    add_text(
        command,
        28,
        55,
        f"{data['trials']} fresh trials | lower is better | evaluations {START_COST}-{BUDGET} | y-axis {PLOT_Y_MIN:.2f}-{PLOT_Y_MAX:.2f}",
        11,
        "#526078",
    )
    add_text(
        command,
        430,
        55,
        f"AUC solo {solo['meanNormalizedAuc']:.3f} | swarm {swarm['meanNormalizedAuc']:.3f}",
        10,
        "#526078",
    )

    grid = []
    for tick in (0.0, 0.05, 0.10, 0.15, 0.20, 0.25):
        y = y_for(tick)
        grid.append(f"line {PLOT_LEFT},{y:.2f} {PLOT_RIGHT},{y:.2f}")
        add_text(command, 24, int(y + 4), f"{tick:.2f}", 12, "#64748b")
    for tick in (START_COST, 12, 16, 20, 24):
        x = x_for(tick)
        grid.append(f"line {x:.2f},{PLOT_TOP} {x:.2f},{PLOT_BOTTOM}")
        add_text(command, int(x - 6), 352, str(tick), 11, "#64748b")
    add_primitive(command, " ".join(grid), "#e2e8f0", "none", 1)
    add_primitive(
        command,
        f"line {PLOT_LEFT},{PLOT_TOP} {PLOT_LEFT},{PLOT_BOTTOM} line {PLOT_LEFT},{PLOT_BOTTOM} {PLOT_RIGHT},{PLOT_BOTTOM}",
        "#94a3b8",
        "none",
        2,
    )
    add_text(command, 280, 378, "Evaluation cost", 12, "#526078")
    add_text(command, 435, 378, "Lead = solo - swarm", 10, "#526078")

    for mode in ("solo-relay", "swarm-relay"):
        presentation = data["modes"][mode]
        curve = presentation["meanNormalizedDistance"]
        points = [(x_for(index), y_for(curve[index])) for index in range(START_COST, cost + 1)]
        color = presentation["color"]
        if len(points) > 1:
            polyline = " ".join(f"{x:.2f},{y:.2f}" for x, y in points)
            add_primitive(command, f"polyline {polyline}", color, "none", 5 if mode == "swarm-relay" else 4)
        x, y = points[-1]
        if mode == "swarm-relay":
            add_primitive(command, f"rectangle {x - 5:.2f},{y - 5:.2f} {x + 5:.2f},{y + 5:.2f}", "none", color, 1)
        else:
            add_primitive(command, f"circle {x:.2f},{y:.2f} {x + 6:.2f},{y:.2f}", "none", color, 1)

    solo_curve = solo["meanNormalizedDistance"]
    swarm_curve = swarm["meanNormalizedDistance"]
    lead = solo_curve[cost] - swarm_curve[cost]
    add_text(command, 64, 400, f"Cost {cost}/{BUDGET}", 12, "#172033")
    add_text(command, 165, 400, f"Solo {solo_curve[cost]:.3f}", 12, solo["color"])
    add_text(command, 285, 400, f"Swarm {swarm_curve[cost]:.3f}", 12, swarm["color"])
    add_text(command, 400, 400, f"Lead {lead:+.3f}", 12, "#172033")
    command.append(str(destination))
    run(command)


def render_gif(data: dict, output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="swarm-solo-gif-") as temporary:
        frame_dir = Path(temporary)
        frames = []
        for cost in range(START_COST, BUDGET + 1):
            frame = frame_dir / f"frame-{cost:02d}.png"
            render_frame(data, cost, frame)
            frames.append((frame, 12))
        for index in range(3):
            frames.append((frame_dir / f"frame-{BUDGET:02d}.png", 100))
        command = ["magick", "-loop", "0"]
        for frame, delay in frames:
            command.extend(["-delay", str(delay), str(frame)])
        command.extend(["-layers", "Optimize", "-colors", "128", str(output)])
        run(command)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", type=Path, help="Confirmation results JSON; also refreshes derived curve data")
    parser.add_argument("--derived", type=Path, default=DEFAULT_DERIVED)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    if args.raw:
        data = extract(args.raw)
        args.derived.parent.mkdir(parents=True, exist_ok=True)
        args.derived.write_text(json.dumps(data, indent=2) + "\n")
    else:
        data = json.loads(args.derived.read_text())
    render_gif(data, args.output)
    print(f"Wrote {args.output} ({args.output.stat().st_size} bytes)")
    print(f"Curve data: {args.derived}")


if __name__ == "__main__":
    main()
