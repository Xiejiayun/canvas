import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { GitHubCopilotOAuthError, type GitHubCopilotIntegration } from "@societas/product-runtime";
import type { ProductAuthService } from "./google-auth.js";

function body(value: unknown, keys: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) throw new TypeError("Invalid GitHub Copilot request.");
  return value as Record<string, unknown>;
}

function version(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new TypeError("A valid connection version is required.");
  return value as number;
}

export function registerGitHubCopilotRoutes(app: FastifyInstance, auth?: ProductAuthService, services?: GitHubCopilotIntegration): void {
  const signedIn = async (request: FastifyRequest, reply: FastifyReply, allowGoogleBearer: boolean): Promise<string | undefined> => {
    let identity;
    try {
      identity = allowGoogleBearer && request.headers.authorization !== undefined
        ? await auth?.authenticateGoogleAccessToken?.(request.headers.authorization)
        : await auth?.authenticate(request.headers.cookie);
    } catch {
      void reply.code(503).send({ error: { code: "authentication_unavailable", message: "Canvas could not verify your session. Try again." } });
      return undefined;
    }
    if (identity?.authMethod !== "google") {
      void reply.code(401).send({ error: { code: "authentication_required", message: "Sign in to Canvas before connecting GitHub Copilot." } });
      return undefined;
    }
    return identity.actorId;
  };
  const operation = (run: (actorId: string, request: FastifyRequest, reply: FastifyReply) => Promise<unknown>, allowGoogleBearer = true) => async (request: FastifyRequest, reply: FastifyReply) => {
    const actorId = await signedIn(request, reply, allowGoogleBearer);
    if (actorId === undefined) return reply;
    if (services === undefined) return reply.code(503).send({ error: { code: "not_configured", message: "GitHub Copilot is not configured on this server." } });
    try { return await run(actorId, request, reply); } catch (error) {
      const conflict = error instanceof Error && "code" in error && error.code === "conflicting_record";
      return reply.code(error instanceof TypeError ? 400 : conflict ? 409 : 502).send({ error: {
        code: conflict ? "connection_changed" : "copilot_connection_failed",
        message: error instanceof TypeError ? "Invalid GitHub Copilot settings. Check the model and timeout, then try again." : conflict ? "The connection changed. Reload its settings and try again." : "GitHub Copilot could not complete this request. Check your authorization and Copilot access, then try again.",
      } });
    }
  };

  app.get("/api/account/github-copilot", async (request, reply) => {
    const actorId = await signedIn(request, reply, true);
    if (actorId === undefined) return reply;
    try {
      return { enabled: services !== undefined, connection: services === undefined
        ? { version: 0, authorized: false, selected: false, model: "", timeoutMs: 180_000 }
        : await services.connections.status(actorId) };
    } catch {
      return reply.code(503).send({ error: { code: "copilot_connection_unavailable", message: "GitHub Copilot settings could not be loaded." } });
    }
  });

  app.post("/api/auth/github-copilot/start", operation(async (actorId, request, reply) => {
    body(request.body, []);
    const started = await services!.oauth.start(actorId);
    return reply.header("set-cookie", started.stateCookie).send({ authorizationUrl: started.authorizationUrl });
  }, false));

  app.get("/api/auth/github-copilot/callback", async (request, reply) => {
    let location = "/?copilot=connected";
    if (services === undefined) location = "/?copilotError=not_configured";
    else {
      try {
        const identity = await auth?.authenticate(request.headers.cookie);
        if (identity?.authMethod !== "google") location = "/?copilotError=session_expired";
        else await services.oauth.complete(identity.actorId, request.query, request.headers.cookie);
      } catch (error) { location = `/?copilotError=${error instanceof GitHubCopilotOAuthError ? error.code : "authorization_failed"}`; }
      reply.header("set-cookie", services.oauth.clearStateCookie());
    }
    return reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").code(302).header("location", location).send();
  });

  app.get("/api/account/github-copilot/models", operation(async (actorId) => ({ models: await services!.connections.listModels(actorId) })));
  app.post("/api/account/github-copilot/test", operation(async (actorId, request) => services!.connections.test(actorId, body(request.body, ["connection"])["connection"])));
  app.put("/api/account/github-copilot", operation(async (actorId, request) => {
    const input = body(request.body, ["expectedVersion", "connection"]);
    return { enabled: true, connection: await services!.connections.save(actorId, version(input["expectedVersion"]), input["connection"]) };
  }));
  app.delete("/api/account/github-copilot", operation(async (actorId, request, reply) => {
    await services!.connections.disconnect(actorId, version(body(request.body, ["expectedVersion"])["expectedVersion"]));
    return reply.code(204).send();
  }));
  app.post("/api/account/github-copilot/deactivate", operation(async (actorId, request, reply) => {
    body(request.body, []);
    await services!.connections.deactivate(actorId);
    return reply.code(204).send();
  }));
}
