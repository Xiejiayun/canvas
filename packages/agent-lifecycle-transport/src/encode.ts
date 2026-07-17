import { AgentLifecycleTransportRejected } from "./errors.js";
import type {
  AgentLifecycleErrorResponse,
  AgentLifecycleRejectionBody,
  AgentLifecycleSuccessResponse,
} from "./types.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function encodeSuccess(
  body: AgentLifecycleSuccessResponse["body"],
): AgentLifecycleSuccessResponse {
  return { statusCode: 200, body: clone(body) };
}

export function encodeTransportError(
  error: AgentLifecycleTransportRejected,
): AgentLifecycleErrorResponse {
  return {
    statusCode: 400,
    body: {
      rejection: {
        code: error.rejection.code,
        message: error.rejection.message,
        detail: {
          path: error.rejection.path,
          ...(error.rejection.detail ?? {}),
        },
      },
    },
  };
}

export function encodeNotFound(): AgentLifecycleErrorResponse {
  return {
    statusCode: 404,
    body: {
      rejection: {
        code: "agent_task_not_found",
        message: "Agent task was not found.",
      },
    },
  };
}

export function encodeConflict(
  rejection: AgentLifecycleRejectionBody,
): AgentLifecycleErrorResponse {
  return { statusCode: 409, body: { rejection: clone(rejection) } };
}

export function encodeDomainRejection(
  rejection: AgentLifecycleRejectionBody,
): AgentLifecycleErrorResponse {
  return { statusCode: 422, body: { rejection: clone(rejection) } };
}

export function encodeInternalError(): AgentLifecycleErrorResponse {
  return {
    statusCode: 500,
    body: {
      rejection: {
        code: "internal_error",
        message: "The Agent lifecycle request could not be completed.",
      },
    },
  };
}
