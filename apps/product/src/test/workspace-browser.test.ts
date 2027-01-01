import { expect, it } from "vitest";
import { openWorkspaceFixture } from "./workspace-browser";

it("retains the failed workspace mount and reports script and page failures without exposing their contents", async () => {
  // Two identical controls trigger the real strict-locator failure without waiting for a timeout.
  const control = '<button aria-label="More workspace tools"></button>';
  const result = await openWorkspaceFixture("export {};", async page => {
    await page.route("**/*", route => {
      if (route.request().resourceType() === "document") {
        return route.fulfill({ contentType: "text/html", body: `
          <div id="root"><div class="module-load-notice"><div role="alert">private content</div></div></div>
          <script src="/@id/virtual:private-module?private-query"></script>
          <script src="/private-chunk.js"></script>
          <script>throw new Error("private message")</script>
          ${control}${control}` });
      }
      if (route.request().url().endsWith("/private-chunk.js")) return route.abort();
      return route.fulfill({ status: 503, body: "private response" });
    });
  }).catch((error: unknown) => error);
  if (!(result instanceof Error)) throw new Error("Expected the duplicate controls to fail the mount");
  expect(result.cause).toMatchObject({ message: expect.stringContaining("strict mode violation") });
  expect(result.message).not.toMatch(/private|127\.0\.0\.1/);
  const details = JSON.parse(result.message.split("Fixture mount ")[1]!);
  expect(details).toEqual({ state: "module-error", pageErrors: 1, scripts: expect.arrayContaining(["entry=503", "dependency=network"]) });
  expect(details.scripts).toHaveLength(2);
}, 30_000);
