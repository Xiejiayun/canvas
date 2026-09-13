import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const MAX_FILES = 256;
const MAX_BYTES = 16 * 1024 * 1024;
export type ShellWorkspace = Record<string, string | null>;
type Files = ShellWorkspace;

function validName(name: string): boolean {
  return name.length > 0 && name.length <= 240 && name.split("/").every((part) => part.length > 0 && part !== "." && part !== ".."
    && !/[\\:*?"<>|]/u.test(part) && ![...part].some((character) => character.charCodeAt(0) < 32) && !/[. ]$/u.test(part)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
}

export function parseShellWorkspace(value: unknown): Files {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid shell workspace transfer.");
  const result: Files = Object.create(null) as Files;
  const names = new Set<string>();
  let bytes = 0;
  const entries = Object.entries(value);
  if (entries.length > MAX_FILES) throw new Error("Shell workspace exceeds 256 files.");
  for (const [name, encoded] of entries) {
    const key = process.platform === "win32" ? name.toLowerCase() : name;
    if (!validName(name) || names.has(key) || (encoded !== null && (typeof encoded !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)))) throw new Error("Shell workspace contains an unsupported path or file.");
    names.add(key);
    if (encoded !== null) bytes += Buffer.byteLength(encoded as string, "base64");
    if (bytes > MAX_BYTES) throw new Error("Shell workspace exceeds 16 MiB.");
    result[name] = encoded as string | null;
  }
  return result;
}

function within(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

export async function readShellWorkspace(directory: string): Promise<Files> {
  if ((await lstat(directory)).isSymbolicLink()) throw new Error("Shell workspace must not be a symbolic link.");
  const root = await realpath(directory);
  const files: Files = Object.create(null) as Files;
  let bytes = 0;
  let entries = 0;
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (++entries > 512) throw new Error("Shell workspace contains too many entries.");
      const path = join(current, entry.name);
      const name = relative(root, path).split(sep).join("/");
      const stat = await lstat(path);
      if (!validName(name) || stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) || !within(root, await realpath(path))) throw new Error("Shell workspace contains an unsupported path or file.");
      if (stat.isDirectory()) { files[name] = null; await walk(path); }
      else {
        if (stat.nlink !== 1 || stat.size > MAX_BYTES || Object.keys(files).length >= MAX_FILES) throw new Error("Shell workspace file limit exceeded.");
        const content = await readFile(path);
        bytes += content.length;
        if (bytes > MAX_BYTES) throw new Error("Shell workspace exceeds 16 MiB.");
        files[name] = content.toString("base64");
      }
    }
  }
  await walk(root);
  return parseShellWorkspace(files);
}


export async function applyShellWorkspace(directory: string, baseline: Files, downloaded: Files): Promise<void> {
const current = await readShellWorkspace(directory);
const changed: string[] = [];
for (const name of new Set([...Object.keys(baseline), ...Object.keys(downloaded)])) {
  if (baseline[name] === downloaded[name]) continue;
  if (current[name] !== baseline[name] && current[name] !== downloaded[name]) throw new Error(`Shell and file tools changed the same file: ${name}. Resolve the conflict before starting another shell.`);
  changed.push(name);
}
const root = await realpath(directory);
// Validate all targets before applying any container output.
for (const name of changed) {
  const target = resolve(root, ...name.split("/"));
  if (!within(root, target)) throw new Error("Shell output escaped the workspace.");
  let parent = dirname(target);
  while (parent !== root) {
    try { if ((await lstat(parent)).isSymbolicLink() || !within(root, await realpath(parent))) throw new Error("Shell output targets a linked directory."); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    parent = dirname(parent);
  }
}
// Remove descendants first, then create parents before their files.
const ordered = [...changed.filter((name) => downloaded[name] === undefined).sort((a, b) => b.length - a.length), ...changed.filter((name) => downloaded[name] !== undefined).sort((a, b) => a.length - b.length)];
for (const name of ordered) {
  const target = resolve(root, ...name.split("/"));
  const data = downloaded[name];
  if (data === undefined) {
    if (baseline[name] === null) {
      try { await rmdir(target); }
      catch (error) { if (!["ENOENT", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
    } else await rm(target, { force: true });
  } else if (data === null) {
    try { if ((await lstat(target)).isFile()) await rm(target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    await mkdir(target, { recursive: true });
  }
  else {
    try { if ((await lstat(target)).isDirectory()) await rmdir(target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    await mkdir(dirname(target), { recursive: true });
    if (!within(root, await realpath(dirname(target)))) throw new Error("Shell output targets a linked directory.");
    const staging = `${target}.canvas-${randomUUID()}.tmp`;
    try {
      const file = await open(staging, "wx", 0o600);
      try { await file.writeFile(Buffer.from(data, "base64")); } finally { await file.close(); }
      await rename(staging, target);
    } finally { await rm(staging, { force: true }); }
  }
}

}
