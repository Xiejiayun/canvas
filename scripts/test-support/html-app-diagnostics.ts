import type { Page, Request } from "playwright";

export function observeHtmlAppFailures(page: Page, origin: string, diagnose: (name: string, evidence: Record<string, unknown>) => void): string[] {
  const pageErrors: string[] = [];
  page.on("pageerror", error => {
    const type = ["TypeError", "ReferenceError", "SyntaxError", "RangeError", "URIError", "EvalError", "AggregateError", "DOMException"].includes(error.name) ? error.name : "Error";
    pageErrors.push(type);
    diagnose("browser page error", { at: new Date().toISOString(), type });
  });

  const failedResponses = new WeakSet<Request>();
  const recordFailure = (request: Request, status?: number) => {
    const resourceType = request.resourceType();
    if ((resourceType !== "document" && resourceType !== "script") || request.serviceWorker()) return;
    const url = new URL(request.url());
    if (url.origin !== origin) return;
    if (request.isNavigationRequest() ? url.pathname !== "/" : request.frame() !== page.mainFrame()) return;
    const entry = resourceType === "document" || url.pathname.endsWith("/browser-entry.tsx");
    const reason = status === undefined ? { failure: request.failure()?.errorText.match(/^net::ERR_[A-Z0-9_]+$/u)?.[0] ?? "unknown" } : { status };
    diagnose("product resource load failed", { at: new Date().toISOString(), resourceType, entry, ...reason });
  };
  page.on("response", response => {
    if (response.status() < 400) return;
    failedResponses.add(response.request());
    recordFailure(response.request(), response.status());
  });
  page.on("requestfailed", request => {
    if (!failedResponses.has(request)) recordFailure(request);
  });
  return pageErrors;
}
