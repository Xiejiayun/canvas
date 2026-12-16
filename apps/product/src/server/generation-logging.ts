import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { generationFailureDiagnostic, isGenerationFailureCode } from "@societas/product-runtime/generation-failure";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import type { ApiHandlerResponse } from "./app.js";

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function generationStepState(value: unknown) {
  const progress = record(value);
  if (!Array.isArray(progress["steps"])) return undefined;
  const steps = progress["steps"].map(record);
  const stepIndex = steps.findIndex(step => step["status"] === "active" || step["status"] === "failed");
  const warnings = Array.isArray(progress["warnings"]) ? progress["warnings"].map(record) : [];
  return {
    ...(stepIndex < 0 ? {} : { stepIndex: stepIndex + 1 }), stepCount: steps.length,
    completedSteps: steps.filter(step => step["status"] === "complete").length,
    skippedSteps: steps.filter(step => step["status"] === "skipped").length,
    warningCodes: [...new Set(warnings.map(warning => warning["code"]).filter(isGenerationFailureCode))].slice(0, 32),
  };
}

/** Log only lifecycle metadata; never serialize a prompt, progress label, or exception. */
export function createGenerationLog(request: Pick<FastifyRequest, "id" | "log">) {
  const diagnosticId = randomUUID();
  const startedAt = performance.now();
  const common = { diagnosticId, requestId: request.id };
  let finished = false;
  let previousStep = "";
  let stepState: ReturnType<typeof generationStepState>;
  const elapsedMs = () => Math.round(performance.now() - startedAt);
  request.log.info({ ...common, event: "generation.started", stage: "request", elapsedMs: 0 }, "Generation started");

  return {
    diagnosticId,
    detached() {
      if (!finished) request.log.info({ ...common, event: "generation.detached", stage: "request", elapsedMs: elapsedMs() }, "Generation client disconnected; saved task continues");
    },
    progress(progress: PrototypeGenerationProgress) {
      if (finished) return;
      stepState = generationStepState(progress);
      const key = JSON.stringify(stepState);
      if (key === previousStep) return;
      previousStep = key;
      request.log.info({ ...common, event: "generation.step", stage: "task", ...stepState, elapsedMs: elapsedMs() }, "Generation step changed");
    },
    finish(response: ApiHandlerResponse): ApiHandlerResponse {
      if (finished) return response;
      finished = true;
      const body = record(response.body);
      stepState = generationStepState(body["progress"] ?? record(body["generation"])["progress"]) ?? stepState;
      const failureKey = body["rejection"] !== undefined ? "rejection" : "error";
      const failure = record(body[failureKey]);
      const failed = response.statusCode >= 400;
      const code = isGenerationFailureCode(failure["code"]) || failure["code"] === "handler_execution_timeout"
        ? failure["code"] : "generation_failed";
      const diagnostic = failed ? generationFailureDiagnostic(failure["detail"]) : undefined;
      const cancelled = response.statusCode === 499 || code === "generation_cancelled" || code === "generation_user_input_cancelled";
      const fields = {
        ...common,
        event: "generation.finished",
        statusCode: response.statusCode,
        outcome: failed && cancelled ? "cancelled" : failed ? "failed" : "completed",
        stage: failed ? "request" : "finalization",
        ...stepState,
        ...diagnostic,
        // Total request time remains distinct from the provider's own elapsed time.
        ...(diagnostic?.elapsedMs === undefined ? {} : { providerElapsedMs: diagnostic.elapsedMs }),
        elapsedMs: elapsedMs(),
        ...(failed ? { failureCode: code } : {}),
      };
      if (failed) request.log.warn(fields, "Generation finished");
      else request.log.info(fields, "Generation finished");
      if (!failed || Object.keys(failure).length === 0) return response;
      return {
        ...response,
        body: { ...body, [failureKey]: { ...failure, detail: {
          ...(isGenerationFailureCode(failure["code"]) ? diagnostic : record(failure["detail"])), diagnosticId,
        } } },
      };
    },
  };
}
