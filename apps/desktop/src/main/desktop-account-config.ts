export function validateGoogleClientId(value: unknown): string {
  if (typeof value !== "string") throw new Error("Google OAuth client ID must be a string.");
  const clientId = value.trim();
  if (clientId.length > 320 || !/^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/u.test(clientId)) {
    throw new Error("Enter a valid Google OAuth Desktop client ID.");
  }
  return clientId;
}

export function normalizeCanvasAccountOrigin(value: string): string {
  if (value.trim() === "") throw new Error("Canvas account server is not configured.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Canvas account server must be an absolute URL.");
  }
  const loopback = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  if ((!loopback && url.protocol !== "https:") || url.username !== "" || url.password !== "" || (url.pathname !== "" && url.pathname !== "/") || url.search !== "" || url.hash !== "") {
    throw new Error("Canvas account server must use HTTPS or loopback HTTP without path, credentials, query, or fragment.");
  }
  return url.origin;
}
