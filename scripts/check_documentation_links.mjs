import { access, readFile, readdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

function proseOnly(markdown) {
  let fence = null;
  return markdown.split("\n").map(line => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker && (!fence || marker[1][0] === fence[0] && marker[1].length >= fence.length)) {
      fence = fence ? null : marker[1];
      return "";
    }
    return fence ? "" : line.replace(/(`+).*?\1/g, "");
  }).join("\n");
}

async function documentationFiles(root) {
  const paths = ["README.md", "PLAN.md", "DESIGN.md"].map(path => resolve(root, path));
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name.endsWith(".md")) paths.push(path);
    }
  }
  await visit(resolve(root, "docs"));
  return paths.sort();
}

export async function checkDocumentationLinks(root = repositoryRoot) {
  const failures = [];
  const files = await documentationFiles(root);
  let localLinks = 0;
  for (const file of files) {
    const source = proseOnly(await readFile(file, "utf8"));
    const targets = [...source.matchAll(/\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\s*\)/g)]
      .map(match => ({ target: match[1] ?? match[2], index: match.index }));
    // Reference definitions also cover image links such as ![diagram][architecture].
    for (const match of source.matchAll(/^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/gm)) {
      targets.push({ target: match[1] ?? match[2], index: match.index });
    }
    for (const { target, index } of targets) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
      const pathname = target.split(/[?#]/, 1)[0];
      if (!pathname) continue;
      localLinks += 1;
      let reason;
      try {
        const path = resolve(dirname(file), decodeURIComponent(pathname));
        const fromRoot = relative(root, path);
        if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(`..${sep}`)) {
          reason = "local link escapes the repository";
        } else if (fromRoot.split(sep).some(part => ["output", "node_modules", "dist", "coverage"].includes(part))) {
          reason = "transient local output is not a portable documentation attachment";
        } else {
          await access(path);
        }
      } catch {
        reason = "local target is missing or invalid";
      }
      if (reason) failures.push({ file: relative(root, file).split(sep).join("/"), line: source.slice(0, index).split("\n").length, target, reason });
    }
  }
  return { files: files.length, localLinks, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await checkDocumentationLinks();
  for (const failure of result.failures) {
    process.stderr.write(`${failure.file}:${failure.line}: ${failure.target}: ${failure.reason}\n`);
  }
  process.stdout.write(`Checked ${result.localLinks} local links in ${result.files} Markdown files; ${result.failures.length} failure(s). Remote URLs and heading anchors are not checked.\n`);
  if (result.failures.length) process.exitCode = 1;
}
