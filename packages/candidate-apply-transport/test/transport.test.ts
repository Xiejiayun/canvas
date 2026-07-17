import assert from "node:assert/strict";
import test from "node:test";
import {
  CandidateApplyRejected,
  type ApplyResult,
  type CandidateApplyAtomicDeps,
  type CandidateApplyAtomicPort,
} from "@societas/candidate-apply";
import {
  CandidateApplyTrustedActorError,
  canonicalCandidateApplyRequestHash,
  handleCandidateApplyRequest,
  type CandidateApplyTransportPorts,
  type DecodedCandidateApplyRequest,
} from "../src/index.js";

const PATH = "/api/boards/board-route/candidate-sets/set-route/apply";

function request(body: unknown, path = PATH): unknown {
  return { method: "POST", path, body };
}

function applyBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    idempotencyKey: "apply-1",
    expectedBaseBoardSequence: 0,
    ...overrides,
  };
}

function deps(
  sequence: number,
  boardId = "board-factory",
  actor: { actorId: string; actorType: "human" | "agent" } = {
    actorId: "trusted-agent",
    actorType: "agent",
  },
): CandidateApplyAtomicDeps {
  const suffix = String(sequence);
  const timestamp = `2026-07-17T00:00:0${suffix}.000Z`;
  return {
    boardId,
    commandId: `command-${suffix}`,
    clientTimestamp: timestamp,
    boardContext: {
      tenantId: "tenant-1",
      actor,
      transactionId: `transaction-${suffix}`,
      acceptedAt: timestamp,
      snapshotId: `snapshot-${suffix}`,
      outboxEventId: `outbox-${suffix}`,
      correlationId: `correlation-${suffix}`,
    },
  };
}

class RecordingAtomicApply implements CandidateApplyAtomicPort {
  readonly calls: Array<{ input: unknown; deps: CandidateApplyAtomicDeps }> = [];
  run: (
    input: unknown,
    deps: CandidateApplyAtomicDeps,
  ) => Promise<ApplyResult>;

  constructor(
    run: (
      input: unknown,
      deps: CandidateApplyAtomicDeps,
    ) => Promise<ApplyResult>,
  ) {
    this.run = run;
  }

  async applyCandidateSet(
    input: unknown,
    applyDeps: CandidateApplyAtomicDeps,
  ): Promise<ApplyResult> {
    this.calls.push({ input, deps: applyDeps });
    return await this.run(input, applyDeps);
  }
}

function ports(
  atomicApply: RecordingAtomicApply,
  depsFor?: (request: DecodedCandidateApplyRequest) => CandidateApplyAtomicDeps,
): CandidateApplyTransportPorts {
  return {
    facadePorts: { atomicApply },
    depsFor: depsFor ?? (() => deps(1)),
  };
}

test("valid routes return 200 and call the atomic facade once", async () => {
  const applied: ApplyResult = {
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: ["revision-1"],
  };
  const atomicApply = new RecordingAtomicApply(async () => applied);

  const response = await handleCandidateApplyRequest(
    request(applyBody()),
    ports(atomicApply),
  );

  assert.deepEqual(response, { statusCode: 200, body: { result: applied } });
  assert.equal(atomicApply.calls.length, 1);
});

test("route boardId and candidateSetId are authoritative", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));
  let decoded: DecodedCandidateApplyRequest | undefined;

  await handleCandidateApplyRequest(
    request(applyBody()),
    ports(atomicApply, (requestValue) => {
      decoded = requestValue;
      return deps(1, "board-wrong");
    }),
  );

  assert.equal(decoded?.boardId, "board-route");
  assert.equal(decoded?.candidateSetId, "set-route");
  assert.equal(atomicApply.calls[0]?.deps.boardId, "board-route");
  assert.deepEqual(atomicApply.calls[0]?.input, {
    ...applyBody(),
    candidateSetId: "set-route",
    actorId: "trusted-agent",
    requestHash: canonicalCandidateApplyRequestHash({
      boardId: "board-route",
      candidateSetId: "set-route",
      expectedBaseBoardSequence: 0,
    }),
  });
});

test("percent-encoded route identifiers are decoded before facade dispatch", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));
  let decoded: DecodedCandidateApplyRequest | undefined;

  await handleCandidateApplyRequest(
    request(applyBody(), "/api/boards/board%3Ademo/candidate-sets/candidate-set%3Atask%3A1/apply"),
    ports(atomicApply, (requestValue) => {
      decoded = requestValue;
      return deps(1);
    }),
  );

  assert.equal(decoded?.boardId, "board:demo");
  assert.equal(decoded?.candidateSetId, "candidate-set:task:1");
});

test("canonical request hash is stable and changes with apply semantics", () => {
  const first = canonicalCandidateApplyRequestHash({
    boardId: "board-route",
    candidateSetId: "set-route",
    expectedBaseBoardSequence: 0,
  });
  const replay = canonicalCandidateApplyRequestHash({
    candidateSetId: "set-route",
    boardId: "board-route",
    expectedBaseBoardSequence: 0,
  });
  const changed = canonicalCandidateApplyRequestHash({
    boardId: "board-route",
    candidateSetId: "set-route",
    expectedBaseBoardSequence: 1,
  });

  assert.equal(first, replay);
  assert.notEqual(first, changed);
});

test("each valid request receives fresh factory deps", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-result",
    appliedRevisionIds: [],
  }));
  const decodedRequests: DecodedCandidateApplyRequest[] = [];
  let sequence = 0;
  const transportPorts = ports(atomicApply, (decoded) => {
    decodedRequests.push(decoded);
    sequence += 1;
    return deps(sequence);
  });

  await handleCandidateApplyRequest(request(applyBody()), transportPorts);
  await handleCandidateApplyRequest(request(applyBody()), transportPorts);

  assert.equal(decodedRequests.length, 2);
  assert.equal(atomicApply.calls.length, 2);
  const first = atomicApply.calls[0]?.deps;
  const second = atomicApply.calls[1]?.deps;
  assert.ok(first !== undefined);
  assert.ok(second !== undefined);
  assert.notEqual(first.commandId, second.commandId);
  assert.notEqual(first.clientTimestamp, second.clientTimestamp);
  assert.notEqual(
    first.boardContext.transactionId,
    second.boardContext.transactionId,
  );
  assert.notEqual(
    first.boardContext.snapshotId,
    second.boardContext.snapshotId,
  );
  assert.notEqual(
    first.boardContext.outboxEventId,
    second.boardContext.outboxEventId,
  );
  assert.notEqual(first.boardContext.acceptedAt, second.boardContext.acceptedAt);
});

test("conflicts map to 409 unchanged", async () => {
  const conflict: ApplyResult = {
    status: "conflict",
    report: { conflicts: [] },
  };
  const atomicApply = new RecordingAtomicApply(async () => conflict);

  const response = await handleCandidateApplyRequest(
    request(applyBody()),
    ports(atomicApply),
  );

  assert.deepEqual(response, {
    statusCode: 409,
    body: { report: conflict.report },
  });
});

test("candidate facade rejections map to 422 unchanged", async () => {
  const rejection = {
    code: "forbidden_field" as const,
    message: "server-owned field is forbidden",
    detail: { path: "$.commandId" },
  };
  const atomicApply = new RecordingAtomicApply(async () => {
    throw new CandidateApplyRejected(rejection);
  });

  const response = await handleCandidateApplyRequest(
    request(applyBody()),
    ports(atomicApply),
  );

  assert.deepEqual(response, { statusCode: 422, body: { rejection } });
});

test("envelope, method, route, and body errors map to 400", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));
  const transportPorts = ports(atomicApply);
  const validRequest = request(applyBody()) as Record<string, unknown>;
  const invalidRequests = [
    { ...validRequest, method: "GET" },
    request(applyBody(), "/api/boards/board-route/apply"),
    { ...validRequest, extra: true },
    request("not-an-object"),
  ];

  for (const invalidRequest of invalidRequests) {
    const response = await handleCandidateApplyRequest(
      invalidRequest,
      transportPorts,
    );
    assert.equal(response.statusCode, 400);
  }
  assert.equal(atomicApply.calls.length, 0);
});

test("server-owned candidateSetId and requestHash are rejected before deps or facade calls", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));
  let factoryCalls = 0;

  for (const [field, value] of [["candidateSetId", "set-body"], ["requestHash", "client-hash"]] as const) {
    const response = await handleCandidateApplyRequest(
      request(applyBody({ [field]: value })),
      ports(atomicApply, () => {
        factoryCalls += 1;
        return deps(1);
      }),
    );

    assert.equal(response.statusCode, 400);
    if (response.statusCode !== 400) throw new Error("unreachable");
    assert.equal(response.body.rejection.detail?.["path"], `$.body.${field}`);
  }
  assert.equal(factoryCalls, 0);
  assert.equal(atomicApply.calls.length, 0);
});

test("awaits the atomic facade before resolving", async () => {
  let release: ((result: ApplyResult) => void) | undefined;
  const delayed = new Promise<ApplyResult>((resolve) => {
    release = resolve;
  });
  const atomicApply = new RecordingAtomicApply(async () => delayed);
  let settled = false;

  const pending = handleCandidateApplyRequest(
    request(applyBody()),
    ports(atomicApply),
  ).then((response) => {
    settled = true;
    return response;
  });
  await Promise.resolve();
  assert.equal(settled, false);

  assert.ok(release !== undefined);
  release({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  });

  assert.equal((await pending).statusCode, 200);
  assert.equal(settled, true);
});

test("unknown operational errors propagate unchanged", async () => {
  const operationalError = new Error("database unavailable");
  const atomicApply = new RecordingAtomicApply(async () => {
    throw operationalError;
  });

  await assert.rejects(
    handleCandidateApplyRequest(request(applyBody()), ports(atomicApply)),
    (error: unknown) => error === operationalError,
  );
});

test("client-supplied actorId is rejected 400 before deps or facade", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));
  let factoryCalls = 0;

  const response = await handleCandidateApplyRequest(
    request(applyBody({ actorId: "client-spoofed" })),
    ports(atomicApply, () => {
      factoryCalls += 1;
      return deps(1);
    }),
  );

  assert.equal(response.statusCode, 400);
  if (response.statusCode !== 400) throw new Error("unreachable");
  assert.equal(response.body.rejection.detail?.["path"], "$.body.actorId");
  assert.equal(factoryCalls, 0);
  assert.equal(atomicApply.calls.length, 0);
});

test("trusted server actorId is injected, not taken from the client", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));

  await handleCandidateApplyRequest(
    request(applyBody()),
    ports(atomicApply, () =>
      deps(1, "board-factory", {
        actorId: "server-authoritative-agent",
        actorType: "agent",
      }),
    ),
  );

  assert.equal(atomicApply.calls.length, 1);
  const input = atomicApply.calls[0]?.input as Record<string, unknown>;
  assert.equal(input["actorId"], "server-authoritative-agent");
});

test("non-agent trusted actor is a config error with zero facade calls", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));

  await assert.rejects(
    handleCandidateApplyRequest(
      request(applyBody()),
      ports(atomicApply, () =>
        deps(1, "board-factory", {
          actorId: "human-1",
          actorType: "human",
        }),
      ),
    ),
    (error: unknown) => error instanceof CandidateApplyTrustedActorError,
  );
  assert.equal(atomicApply.calls.length, 0);
});

test("empty trusted actorId is a config error with zero facade calls", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));

  await assert.rejects(
    handleCandidateApplyRequest(
      request(applyBody()),
      ports(atomicApply, () =>
        deps(1, "board-factory", { actorId: "", actorType: "agent" }),
      ),
    ),
    (error: unknown) => error instanceof CandidateApplyTrustedActorError,
  );
  assert.equal(atomicApply.calls.length, 0);
});

test("malformed trusted deps fail closed with zero facade calls", async () => {
  const atomicApply = new RecordingAtomicApply(async () => ({
    status: "applied" as const,
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  }));
  const base = deps(1);
  const malformed: unknown[] = [
    undefined,
    null,
    "not-an-object",
    {},
    { ...base, boardContext: undefined },
    { ...base, boardContext: "nope" },
    { ...base, boardContext: { ...base.boardContext, actor: undefined } },
    { ...base, boardContext: { ...base.boardContext, actor: null } },
    {
      ...base,
      boardContext: { ...base.boardContext, actor: { actorType: "agent" } },
    },
    {
      ...base,
      boardContext: {
        ...base.boardContext,
        actor: { actorId: 42, actorType: "agent" },
      },
    },
    {
      ...base,
      boardContext: {
        ...base.boardContext,
        actor: { actorId: null, actorType: "agent" },
      },
    },
    {
      ...base,
      boardContext: {
        ...base.boardContext,
        actor: { actorId: { id: "x" }, actorType: "agent" },
      },
    },
  ];

  for (const value of malformed) {
    await assert.rejects(
      handleCandidateApplyRequest(
        request(applyBody()),
        ports(
          atomicApply,
          () => value as unknown as CandidateApplyAtomicDeps,
        ),
      ),
      (error: unknown) => error instanceof CandidateApplyTrustedActorError,
    );
  }
  assert.equal(atomicApply.calls.length, 0);
});
