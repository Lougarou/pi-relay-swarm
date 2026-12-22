const BASE_ENVIRONMENT = [
  "PATH",
  "Path",
  "HOME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SYSTEMROOT",
  "SystemRoot",
  "COMSPEC",
  "ComSpec",
  "PATHEXT",
  "WINDIR",
];

export function scrubEnvironment(
  source: NodeJS.ProcessEnv,
  additionalAllowlist: readonly string[] = [],
): Record<string, string> {
  const allowed = new Set([...BASE_ENVIRONMENT, ...additionalAllowlist]);
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || !allowed.has(key)) continue;
    if (/^KCAP_/i.test(key)) continue;
    result[key] = value;
  }

  return result;
}

export function validateEnvironmentAllowlist(names: readonly string[]): void {
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`Invalid environment variable name: ${JSON.stringify(name)}`);
    }
    if (/^KCAP_/i.test(name)) {
      throw new Error("KCAP_* variables cannot be passed to relay legs");
    }
  }
}
