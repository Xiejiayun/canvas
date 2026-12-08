import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";

function isAcceptablePython(file, prefixArgs, env) {
  const probe = spawnSync(file, [...prefixArgs, "--version"], {
    env,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  if (probe.error || probe.status !== 0) return false;
  const output = `${probe.stdout ?? ""}${probe.stderr ?? ""}`.trim();
  const match = /^Python ([0-9]+)\.([0-9]+)\./u.exec(output);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 3 || (major === 3 && minor >= 11);
}

function windowsFallbackPythonPaths(env) {
  const candidates = [];
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const rawDir of pathValue.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/gu, "");
    if (!dir) continue;
    // Azure CLI on Windows ships a standalone Python 3.11+ runtime next to wbin/.
    if (/[\\/]Azure[\\/]CLI2[\\/]wbin$/iu.test(dir)) {
      const azurePython = resolve(dir, "..", "python.exe");
      if (existsSync(azurePython)) candidates.push(azurePython);
    }
  }
  const programFiles = [env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean);
  for (const base of programFiles) {
    const azurePython = join(base, "Microsoft SDKs", "Azure", "CLI2", "python.exe");
    if (existsSync(azurePython) && !candidates.includes(azurePython)) {
      candidates.push(azurePython);
    }
  }
  const azWhere = spawnSync("where.exe", ["az"], {
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  if (!azWhere.error && azWhere.status === 0) {
    for (const line of (azWhere.stdout ?? "").split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!/\.cmd$/iu.test(trimmed)) continue;
      const azurePython = resolve(dirname(trimmed), "..", "python.exe");
      if (existsSync(azurePython) && !candidates.includes(azurePython)) {
        candidates.push(azurePython);
      }
    }
  }
  return candidates;
}

export function resolvePython3(env = process.env, platform = process.platform) {
  const explicit = env.CANVAS_PYTHON?.trim() || env.PYTHON?.trim();
  const candidates = [];
  if (explicit) {
    candidates.push({ file: explicit, prefixArgs: [] });
  }
  if (platform === "win32") {
    candidates.push(
      { file: "python3", prefixArgs: [] },
      { file: "py", prefixArgs: ["-3"] },
      { file: "python", prefixArgs: [] },
    );
    for (const fallbackPath of windowsFallbackPythonPaths(env)) {
      candidates.push({ file: fallbackPath, prefixArgs: [] });
    }
  } else {
    candidates.push(
      { file: "python3", prefixArgs: [] },
      { file: "python", prefixArgs: [] },
    );
  }

  for (const candidate of candidates) {
    if (isAcceptablePython(candidate.file, candidate.prefixArgs, env)) {
      return candidate;
    }
  }

  throw new Error(
    "Unable to find Python 3.11 or newer on PATH (tried python3, py -3, and python). Install Python 3.11+ or set CANVAS_PYTHON.",
  );
}

const args = process.argv.slice(2);
if (args.length === 0) {
  process.stderr.write("Usage: node run-python.mjs <python args...>\n");
  process.exit(1);
}

try {
  const python = resolvePython3(process.env, process.platform);
  const result = spawnSync(python.file, [...python.prefixArgs, ...args], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) {
    process.stderr.write(`${result.error.message}\n`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
