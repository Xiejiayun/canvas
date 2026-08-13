export function isExternalUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (url.protocol === "https:" || url.protocol === "mailto:")
      && url.username === ""
      && url.password === "";
  } catch {
    return false;
  }
}
