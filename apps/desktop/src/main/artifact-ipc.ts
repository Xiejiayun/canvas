export function assertArtifactIpcSender(input: { knownSender: boolean; mainFrame: boolean; url: string }, rendererUrl: string): void {
  if (!input.knownSender || !input.mainFrame) throw new Error("Artifact storage is available only to the Canvas application frame.");
  const actual = new URL(input.url), expected = new URL(rendererUrl);
  actual.hash = ""; actual.search = "";
  if (actual.href !== expected.href || actual.protocol !== "file:") throw new Error("Artifact storage rejected an unknown application origin.");
}

export function artifactIpcInput<T>(input: unknown): T {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new Error("Artifact storage input must be an object.");
  return input as T;
}
