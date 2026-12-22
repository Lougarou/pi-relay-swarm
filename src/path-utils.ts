import path from "node:path";

export function normalizeArtifactPath(input: string): string {
  if (!input || input.includes("\0") || input.includes("\\")) {
    throw new Error(`Invalid artifact path: ${JSON.stringify(input)}`);
  }
  if (path.posix.isAbsolute(input) || path.win32.isAbsolute(input)) {
    throw new Error(`Artifact path must be relative: ${input}`);
  }
  const normalized = path.posix.normalize(input);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Artifact path escapes the workspace: ${input}`);
  }
  return normalized;
}

export function pathFromArtifact(root: string, artifactPath: string): string {
  return path.join(root, ...normalizeArtifactPath(artifactPath).split("/"));
}

export function isPathInside(parent: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function pathsOverlap(a: string, b: string): boolean {
  return isPathInside(a, b) || isPathInside(b, a);
}
