/* global Buffer, process */
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

const ROOT = "/workspace", MAX_BYTES = 16 * 1024 * 1024;
function validPath(path) {
  return typeof path === "string" && path.length > 0 && path.length <= 240 && path.split("/").every((part) => part && part !== "." && part !== ".." && !/[\\:*?"<>|]/u.test(part) && ![...part].some((character) => character.charCodeAt(0) < 32) && !/[. ]$/u.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
}
async function download() {
  const files = Object.create(null); let bytes = 0, entries = 0;
  async function visit(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name), name = relative(ROOT, path), stat = await lstat(path);
      if (++entries > 256 || !validPath(name) || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || (stat.isFile() && stat.nlink !== 1)) throw new Error("Unsupported workspace file.");
      if (stat.isDirectory()) { files[name] = null; await visit(path); }
      else { if (stat.size > MAX_BYTES) throw new Error("Workspace exceeds its limit."); const content = await readFile(path); bytes += content.length; if (bytes > MAX_BYTES) throw new Error("Workspace exceeds its limit."); files[name] = content.toString("base64"); }
    }
  }
  await visit(ROOT); return files;
}
async function upload() {
  const chunks = []; let received = 0;
  for await (const chunk of process.stdin) { received += chunk.length; if (received > MAX_BYTES * 2) throw new Error("Request exceeds its limit."); chunks.push(chunk); }
  const files = JSON.parse(Buffer.concat(chunks).toString());
  if (!files || typeof files !== "object" || Array.isArray(files) || Object.keys(files).length > 256) throw new Error("Invalid workspace.");
  let bytes = 0;
  for (const [name, encoded] of Object.entries(files)) {
    if (!validPath(name) || (encoded !== null && (typeof encoded !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)))) throw new Error("Invalid workspace file.");
    if (encoded !== null) bytes += Buffer.byteLength(encoded, "base64");
    if (bytes > MAX_BYTES) throw new Error("Workspace exceeds its limit.");
  }
  for (const name of await readdir(ROOT)) await rm(join(ROOT, name), { recursive: true, force: true });
  for (const [name, encoded] of Object.entries(files)) {
    const path = join(ROOT, name);
    await mkdir(encoded === null ? path : dirname(path), { recursive: true });
    if (encoded !== null) await writeFile(path, Buffer.from(encoded, "base64"), { mode: 0o600 });
  }
  return { status: "synchronized" };
}
try {
  if (process.getuid() !== 1000) throw new Error("Workspace helper must be unprivileged.");
  process.stdout.write(JSON.stringify(process.argv[2] === "download" ? await download() : await upload()));
} catch { process.stderr.write("Unsupported or oversized workspace transfer."); process.exitCode = 1; }
