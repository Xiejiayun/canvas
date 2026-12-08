import { stat, readFile } from "node:fs/promises";

/** Caches a small secret/token file by path and mtimeMs so hot HTTP clients avoid reading disk on every call while still picking up live Key Vault secret rotations immediately. */
interface CachedTokenEntry {
  mtimeMs: number;
  value: string;
}

const TOKEN_FILE_CACHE = new Map<string, CachedTokenEntry>();

export async function readCachedTokenFile(
  path: string,
  readToken?: (path: string) => Promise<string>,
): Promise<string> {
  if (readToken !== undefined) {
    return (await readToken(path)).trim();
  }
  const info = await stat(path);
  const cached = TOKEN_FILE_CACHE.get(path);
  if (cached !== undefined && cached.mtimeMs === info.mtimeMs) {
    return cached.value;
  }
  const value = (await readFile(path, "utf8")).trim();
  TOKEN_FILE_CACHE.set(path, { mtimeMs: info.mtimeMs, value });
  return value;
}

export function clearTokenFileCacheForTesting(): void {
  TOKEN_FILE_CACHE.clear();
}
