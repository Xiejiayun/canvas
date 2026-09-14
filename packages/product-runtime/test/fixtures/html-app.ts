import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";

export function htmlAppResponse(preset: "web" | "mobile" = "web") {
  return {
    name: "Community sessions", preset,
    defaultViewport: preset === "web" ? { width: 1280, height: 800 } : { width: 390, height: 844 },
    entrypoint: "index.html",
    files: [
      { path: "index.html", content: '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Community sessions</title><link rel="stylesheet" href="styles.css"></head><body><main><h1>Time for something new</h1><p>Join your community.</p><button id="book">Book a session</button><p id="status" role="status"></p></main><script src="app.js"></script></body></html>\n' },
      { path: "styles.css", content: ':root { --accent: #4338ca; }\nbody { margin: 0; color: #172033; background: #fff; font-family: system-ui; } main { display: grid; gap: 1.5rem; padding: clamp(1rem, 5vw, 4rem); } button { padding: 1rem; color: white; background: var(--accent); border: 0; } @media(max-width: 480px) { h1 { font-size: 2rem; } }\n' },
      { path: "app.js", content: 'document.querySelector("#book").addEventListener("click", () => { document.querySelector("#status").textContent = "Booking confirmed locally"; });\n' },
    ],
  };
}

export function htmlAppDocument(prototypeId = "html-app", now = "2026-09-14T00:00:00.000Z"): HtmlPrototypeDocument {
  return { ...htmlAppResponse(), schemaVersion: 1, kind: "html", prototypeId, createdAt: now, updatedAt: now };
}
