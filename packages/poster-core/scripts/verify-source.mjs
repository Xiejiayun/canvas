import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { adaptUpstream, restoreUpstream } from "./upstream-adaptations.mjs";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("upstream-manifest.json", root), "utf8"));
for (const record of manifest.files) {
  const bytes = await readFile(new URL(record.targetPath, root));
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== record.sha256) throw new Error(`Upstream bytes changed: ${record.targetPath}`);
  if (record.adaptations?.length) {
    const restored = restoreUpstream(record.targetPath, bytes);
    if (JSON.stringify(restored.adaptations) !== JSON.stringify(record.adaptations)) throw new Error(`Adaptation record mismatch: ${record.targetPath}`);
    if (createHash("sha256").update(restored.bytes).digest("hex") !== record.preAdaptationSha256) throw new Error(`Adaptation reversibility mismatch: ${record.targetPath}`);
    if (!adaptUpstream(record.targetPath, restored.bytes).bytes.equals(bytes)) throw new Error(`Adaptation replay mismatch: ${record.targetPath}`);
    if (record.transformation === "identity" && record.preAdaptationSha256 !== record.sourceSha256) throw new Error(`Source byte mismatch before adaptation: ${record.targetPath}`);
  } else {
    if (record.transformation === "identity" && actual !== record.sourceSha256) throw new Error(`Source byte mismatch: ${record.targetPath}`);
    if (adaptUpstream(record.targetPath, bytes).adaptations.length) throw new Error(`Missing declared adaptation: ${record.targetPath}`);
  }
}
console.log(`Verified ${manifest.files.length} extracted files from ${manifest.commit}; ${manifest.files.filter(record => record.adaptations?.length).length} explicitly adapted`);
