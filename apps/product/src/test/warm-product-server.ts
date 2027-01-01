import { expect } from "vitest";
import { createProductServer } from "../server/app";

// Fastify loads the schema compilers and HTTP injector on first use per worker.
// Keep that cost in suite setup and give each route test its own fresh server.
export async function warmProductServer() {
  const app = await createProductServer({ serveStatic: false });
  try {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
  } finally {
    await app.close();
  }
}
