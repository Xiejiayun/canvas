import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { assertPosterScene, clonePoster, type FontSourcesValidator } from "#poster-domain";
import { createTextEngine, type TextEngineModules } from "@societas/poster-core/text-layout";

const requireAsset = createRequire(import.meta.url);
const RUNTIME_IDENTITY = "030d65d13d253da1eb1f4ded394fc1f491193b0d7e104f66c1a886067e92eab0";
const MODULES = [
  ["harfbuzz", 444722, "839486c4ae4447a8df45222d0e60784989a282469559ef10c20dea1beb199043"],
  ["codec", 809704, "e919fe1e06321a2d6ec20757b42ca6de1d672fcae142bc7ea01f00cf88618d9c"],
  ["viiiffi", 36, "f8db20e602de57a7e2db9bbec79818dc84641fcade04320ff20e4efe35313f3c"],
  ["viiiffffi", 38, "cfaf1ce5afa655c08211e40063aaef9057419477395ce9eec21deb6406221a56"],
  ["viiiffffffi", 40, "f31e99256848d04407cbe370abcca1a0fa674788d827575c6e6b39ba50acdc5c"],
  ["viiii", 34, "ba91fb0d020dad1faf352b10ebfde147a0311d56cbd4da234246a82aae5fa597"],
] as const;
async function loadModules(runtimeDirectory?: string): Promise<TextEngineModules> {
  const compiled: Record<string, WebAssembly.Module> = {};
  for (const [id, length, digest] of MODULES) {
    // Resolve the installed package, including from a bundled Product entry.
    // No request-controlled URL or filesystem path reaches this loader.
    const path = runtimeDirectory === undefined
      ? requireAsset.resolve(`@societas/poster-core/assets/text-runtime/${id}.wasm`)
      : resolve(runtimeDirectory, `${id}.wasm`);
    const bytes = await readFile(path);
    if (bytes.length !== length || createHash("sha256").update(bytes).digest("hex") !== digest) {
      throw new Error(`Poster text runtime integrity mismatch: ${id}`);
    }
    compiled[id] = await WebAssembly.compile(bytes);
  }
  const hb = compiled["harfbuzz"], codec = compiled["codec"];
  if (!hb || !codec) throw new Error("Poster text runtime is incomplete.");
  return { hb, codec, callbacks: Object.freeze(compiled), identity: RUNTIME_IDENTITY };
}

/** Server and Desktop use the same actual-byte font admission as the editor.
 * Only compiled, immutable WASM modules are shared. Each admission releases its
 * font bytes and native memory, including after a corrupt font is rejected.
 */
export function createNodePosterFontValidator(options: {
  /** Trusted app packaging location. Never accept this from a document or request. */
  runtimeDirectory?: string;
} = {}): FontSourcesValidator {
  const runtimeDirectory = options.runtimeDirectory === undefined ? undefined : resolve(options.runtimeDirectory);
  let compiledModules: Promise<TextEngineModules> | undefined;
  return async (scene, resources) => {
    assertPosterScene(scene);
    if (scene.schemaVersion !== 4 || Object.keys(scene.fontSources).length === 0) return;
    const owned = clonePoster(scene);
    const bytes = Object.fromEntries(Object.keys(scene.fontSources).map(id => {
      const source = resources[id];
      if (!(source instanceof Uint8Array)) throw new Error(`Poster font source is missing: ${id}`);
      return [id, Uint8Array.from(source)];
    }));
    compiledModules ??= loadModules(runtimeDirectory);
    const engine = await createTextEngine(await compiledModules);
    try { await engine.validateFontSources(owned, bytes); }
    finally { engine.dispose(); }
  };
}

export const validatePosterFontSources = createNodePosterFontValidator();
