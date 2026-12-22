import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathFromArtifact } from "./path-utils.ts";
import type { ArtifactFile, Candidate } from "./types.ts";

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = await fs.open(filePath, "r");
  try {
    for await (const chunk of stream.readableWebStream()) {
      hash.update(chunk as Uint8Array);
    }
  } finally {
    await stream.close();
  }
  return hash.digest("hex");
}

async function assertRegularFileWithoutSymlinks(root: string, filePath: string): Promise<void> {
  const relative = path.relative(root, filePath);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Artifact escapes its root: ${filePath}`);
  }

  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink()) throw new Error(`Symbolic links are not allowed: ${current}`);
  }
  const stat = await fs.lstat(filePath);
  if (!stat.isFile()) throw new Error(`Artifact is not a regular file: ${filePath}`);
}

function artifactHash(files: ArtifactFile[]): string {
  const content = files.map((file) => ({
    path: file.path,
    sha256: file.sha256,
    size: file.size,
  }));
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

export class CheckpointStore {
  readonly runDirectory: string;
  readonly checkpointDirectory: string;

  constructor(runDirectory: string) {
    this.runDirectory = runDirectory;
    this.checkpointDirectory = path.join(runDirectory, "checkpoints");
  }

  checkpointPath(candidate: Candidate): string {
    return path.join(this.checkpointDirectory, candidate.artifactHash);
  }

  async createCandidate(options: {
    id: string;
    sourceWorkspace: string;
    artifactPaths: string[];
    score?: number;
    createdAt?: string;
  }): Promise<Candidate> {
    const sourceRoot = await fs.realpath(options.sourceWorkspace);
    const temporary = path.join(this.checkpointDirectory, `.tmp-${randomUUID()}`);
    await fs.mkdir(temporary, { recursive: true });

    try {
      const files: ArtifactFile[] = [];
      for (const artifactPath of [...options.artifactPaths].sort()) {
        const source = pathFromArtifact(sourceRoot, artifactPath);
        await assertRegularFileWithoutSymlinks(sourceRoot, source);
        const destination = pathFromArtifact(temporary, artifactPath);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.copyFile(source, destination);
        const stat = await fs.stat(destination);
        await fs.chmod(destination, stat.mode & 0o777);
        files.push({
          path: artifactPath,
          sha256: await hashFile(destination),
          size: stat.size,
          mode: stat.mode & 0o777,
        });
      }

      const hash = artifactHash(files);
      const destination = path.join(this.checkpointDirectory, hash);
      try {
        await fs.rename(temporary, destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          const existing = await fs.stat(destination).catch(() => undefined);
          if (!existing) throw error;
        }
      }

      return {
        id: options.id,
        artifactHash: hash,
        createdAt: options.createdAt ?? new Date().toISOString(),
        files,
        score: options.score,
      };
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }

  async overlay(candidate: Candidate, workspace: string): Promise<string> {
    const checkpoint = await fs.realpath(this.checkpointPath(candidate));
    for (const file of candidate.files) {
      const source = pathFromArtifact(checkpoint, file.path);
      await assertRegularFileWithoutSymlinks(checkpoint, source);
      const destination = pathFromArtifact(workspace, file.path);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(source, destination);
      await fs.chmod(destination, file.mode);
      if (await hashFile(destination) !== file.sha256) {
        throw new Error(`Checkpoint verification failed for ${file.path}`);
      }
    }
    return workspace;
  }

  async materialize(candidate: Candidate, workspace: string): Promise<string> {
    const checkpoint = await fs.realpath(this.checkpointPath(candidate));
    await fs.mkdir(path.dirname(workspace), { recursive: true });
    await fs.mkdir(workspace, { recursive: false });

    try {
      for (const file of candidate.files) {
        const source = pathFromArtifact(checkpoint, file.path);
        await assertRegularFileWithoutSymlinks(checkpoint, source);
        const destination = pathFromArtifact(workspace, file.path);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.copyFile(source, destination);
        await fs.chmod(destination, file.mode);
        if (await hashFile(destination) !== file.sha256) {
          throw new Error(`Checkpoint verification failed for ${file.path}`);
        }
      }
      return workspace;
    } catch (error) {
      await fs.rm(workspace, { recursive: true, force: true });
      throw error;
    }
  }
}
