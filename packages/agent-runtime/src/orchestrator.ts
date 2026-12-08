import {
  evaluateAgentCandidateReadiness,
  routeAgentModel,
  validateAgentRunObservation,
  type AgentBudgetUsage,
  type AgentHandoff,
  type AgentIntermediateArtifact,
  type AgentModelPolicy,
  type AgentModelRoute,
  type AgentNodeObservation,
  type AgentPersona,
  type AgentPhaseNode,
  type AgentRun,
  type AgentRunObservation,
  type AgentSourceReference,
  type CuratedModel,
  type ReviewerFinding,
} from "@societas/agent-lifecycle-contracts";

export interface AgentOrchestrationRecord {
  projectId: string;
  run: AgentRun;
  observationVersion: number;
  observation: AgentRunObservation;
}

export interface AgentOrchestrationStorePort {
  getRun(projectId: string, runId: string): Promise<AgentOrchestrationRecord | undefined>;
  saveObservation(input: {
    projectId: string;
    runId: string;
    expectedVersion: number;
    observation: AgentRunObservation;
    actorId: string;
    idempotencyKey: string;
  }): Promise<AgentOrchestrationRecord>;
}

export interface AgentOrchestrationIdentity {
  now(): string;
  newId(kind: "attempt"): string;
}

export interface AgentNodeExecutionContext {
  run: AgentRun;
  node: AgentPhaseNode;
  persona: AgentPersona;
  route: AgentModelRoute;
  attemptId: string;
  dependencyOutputRefs: string[];
  sources: AgentSourceReference[];
  intermediateArtifacts: AgentIntermediateArtifact[];
  findings: ReviewerFinding[];
}

export interface AgentNodeExecutionResult {
  usage: AgentBudgetUsage;
  message: string;
  outputRefs?: string[];
  sources?: AgentSourceReference[];
  intermediateArtifacts?: AgentIntermediateArtifact[];
  handoffs?: AgentHandoff[];
  findings?: ReviewerFinding[];
  resolvedFindingIds?: string[];
}

export interface AgentNodeExecutor {
  execute(context: AgentNodeExecutionContext): Promise<AgentNodeExecutionResult>;
}

export interface AgentOrchestratorOptions {
  actorId: string;
  maxParallelism: number;
  maxAttemptsPerNode: number;
  models: CuratedModel[];
  policies: AgentModelPolicy[];
  identity: AgentOrchestrationIdentity;
}

export interface RunAgentOrchestrationOptions {
  recoverInterrupted?: boolean;
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${field} must be a positive safe integer`);
  return value;
}

function requiredString(value: string, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${field} must be a non-empty string`);
  return value;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

const OUTPUT_VALIDATION_FAILURE_CODE = "output_validation_failed";

function formatValidationFailure(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `${OUTPUT_VALIDATION_FAILURE_CODE}: ${detail}`;
}

function emptyUsage(): AgentBudgetUsage {
  return { inputTokens: 0, outputTokens: 0, costMicros: 0, wallClockMs: 0 };
}

export function createInitialAgentRunObservation(run: AgentRun): AgentRunObservation {
  if (run.status !== "planned") throw new Error("initial AgentRun status must be planned");
  const observation: AgentRunObservation = {
    runId: run.runId,
    status: "planned",
    nodeObservations: run.phaseDag.map((node): AgentNodeObservation => ({
      nodeId: node.nodeId,
      status: node.dependsOn.length === 0 ? "queued" : "blocked",
      attemptIds: [],
      attemptRoutes: [],
      progress: {
        completed: 0,
        total: 1,
        unit: "task",
        message: node.dependsOn.length === 0 ? "Queued" : "Waiting for dependencies",
      },
      usage: emptyUsage(),
      outputRefs: [],
      updatedAt: run.createdAt,
    })),
    sources: [],
    intermediateArtifacts: [],
    handoffs: [],
    findings: [],
    updatedAt: run.createdAt,
  };
  validateAgentRunObservation(observation, run);
  return observation;
}

function appendUnique<T>(target: T[], incoming: readonly T[], identity: (value: T) => string): void {
  const seen = new Set(target.map(identity));
  for (const value of incoming) {
    const id = identity(value);
    if (seen.has(id)) throw new Error(`Agent executor returned duplicate evidence '${id}'`);
    target.push(clone(value));
    seen.add(id);
  }
}

function addUsage(target: AgentBudgetUsage, delta: AgentBudgetUsage): AgentBudgetUsage {
  const values = [delta.inputTokens, delta.outputTokens, delta.costMicros, delta.wallClockMs];
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error("Agent executor usage must contain non-negative safe integers");
  }
  const result = {
    inputTokens: target.inputTokens + delta.inputTokens,
    outputTokens: target.outputTokens + delta.outputTokens,
    costMicros: target.costMicros + delta.costMicros,
    wallClockMs: target.wallClockMs + delta.wallClockMs,
  };
  if (Object.values(result).some((value) => !Number.isSafeInteger(value))) {
    throw new Error("Agent executor usage exceeded the safe integer range");
  }
  return result;
}

function exceedsBudget(node: AgentPhaseNode, usage: AgentBudgetUsage): boolean {
  return usage.inputTokens + usage.outputTokens > node.budgets.maxTokens
    || usage.costMicros > node.budgets.maxCostMicros
    || usage.wallClockMs > node.budgets.maxWallClockMs;
}

function openHardFindings(observation: AgentRunObservation, reviewerIds: ReadonlySet<string>): ReviewerFinding[] {
  return observation.findings.filter((finding) =>
    reviewerIds.has(finding.reviewerNodeId)
    && finding.status !== "resolved"
    && (finding.severity === "blocker" || finding.severity === "major"));
}

function terminal(status: AgentNodeObservation["status"]): boolean {
  return status === "succeeded" || status === "cancelled" || status === "skipped";
}

function dependenciesComplete(
  node: AgentPhaseNode,
  observations: ReadonlyMap<string, AgentNodeObservation>,
): boolean {
  return node.dependsOn.every((dependency) => {
    const status = observations.get(dependency)?.status;
    return status === "succeeded" || status === "skipped";
  });
}

export class AgentOrchestrator {
  readonly #store: AgentOrchestrationStorePort;
  readonly #executor: AgentNodeExecutor;
  readonly #options: AgentOrchestratorOptions;
  readonly #policies: ReadonlyMap<string, AgentModelPolicy>;

  constructor(
    store: AgentOrchestrationStorePort,
    executor: AgentNodeExecutor,
    options: AgentOrchestratorOptions,
  ) {
    requiredString(options.actorId, "actorId");
    positiveInteger(options.maxParallelism, "maxParallelism");
    positiveInteger(options.maxAttemptsPerNode, "maxAttemptsPerNode");
    if (options.models.length === 0) throw new Error("models must not be empty");
    if (options.policies.length === 0) throw new Error("policies must not be empty");
    const policies = new Map(options.policies.map((policy) => [policy.policyId, clone(policy)]));
    if (policies.size !== options.policies.length) throw new Error("policy IDs must be unique");
    this.#store = store;
    this.#executor = executor;
    this.#options = {
      actorId: options.actorId,
      maxParallelism: options.maxParallelism,
      maxAttemptsPerNode: options.maxAttemptsPerNode,
      models: clone(options.models),
      policies: clone(options.policies),
      identity: options.identity,
    };
    this.#policies = policies;
  }

  async run(
    projectId: string,
    runId: string,
    options: RunAgentOrchestrationOptions = {},
  ): Promise<AgentOrchestrationRecord> {
    requiredString(projectId, "projectId");
    requiredString(runId, "runId");
    const loaded = await this.#store.getRun(projectId, runId);
    if (loaded === undefined) throw new Error(`Agent orchestration Run '${runId}' was not found`);
    let record: AgentOrchestrationRecord = loaded;
    if (record.observation.status === "succeeded" || record.observation.status === "failed" || record.observation.status === "cancelled") {
      return record;
    }

    const interrupted = record.observation.nodeObservations.filter((node) => node.status === "running");
    if (record.observation.status === "running" && options.recoverInterrupted !== true) {
      return record;
    }
    if (interrupted.length > 0) {
      const recovered = clone(record.observation);
      const now = this.#options.identity.now();
      for (const node of recovered.nodeObservations) {
        if (node.status !== "running") continue;
        node.status = "failed";
        node.progress = { completed: node.progress.completed, total: node.progress.total, unit: node.progress.unit, message: "Interrupted; retry queued" };
        node.updatedAt = now;
      }
      recovered.status = "partial";
      recovered.updatedAt = now;
      record = await this.#save(record, recovered);
    }

    if (record.observation.status === "planned") {
      const started = clone(record.observation);
      started.status = "running";
      started.updatedAt = this.#options.identity.now();
      record = await this.#save(record, started);
    }

    while (record.observation.status === "running" || record.observation.status === "partial") {
      const byNode = new Map(record.observation.nodeObservations.map((node) => [node.nodeId, node]));
      const openFindings = record.observation.findings.filter((finding) =>
        finding.status !== "resolved" && (finding.severity === "blocker" || finding.severity === "major"));
      const skippedRepairIds: string[] = [];
      const ready: AgentPhaseNode[] = [];

      for (const node of record.run.phaseDag) {
        const observed = byNode.get(node.nodeId)!;
        if (terminal(observed.status) || observed.status === "running") continue;
        if (!dependenciesComplete(node, byNode)) continue;
        if (exceedsBudget(node, observed.usage)) continue;
        if (observed.status === "failed" && observed.attemptIds.length >= this.#options.maxAttemptsPerNode) continue;
        if (node.phase === "repair") {
          const reviewerDependencies = new Set(node.dependsOn.filter((dependency) =>
            record.run.phaseDag.find((candidate) => candidate.nodeId === dependency)?.role === "reviewer"));
          if (openHardFindings(record.observation, reviewerDependencies).length === 0) {
            skippedRepairIds.push(node.nodeId);
            continue;
          }
        }
        ready.push(node);
      }

      if (skippedRepairIds.length > 0) {
        const skipped = clone(record.observation);
        const now = this.#options.identity.now();
        for (const node of skipped.nodeObservations) {
          if (!skippedRepairIds.includes(node.nodeId)) continue;
          node.status = "skipped";
          node.progress = { completed: 1, total: 1, unit: "task", message: "No blocking reviewer finding" };
          node.updatedAt = now;
        }
        skipped.updatedAt = now;
        record = await this.#save(record, skipped);
        continue;
      }

      if (ready.length === 0) {
        const finalCandidate = clone(record.observation);
        finalCandidate.status = "succeeded";
        finalCandidate.updatedAt = this.#options.identity.now();
        const readiness = evaluateAgentCandidateReadiness(record.run, finalCandidate);
        if (readiness.ready) return this.#save(record, finalCandidate);
        const failed = clone(record.observation);
        failed.status = "failed";
        failed.updatedAt = this.#options.identity.now();
        for (const node of failed.nodeObservations) {
          if (node.status === "blocked" || node.status === "queued") {
            node.status = "cancelled";
            node.progress = { completed: node.progress.completed, total: node.progress.total, unit: node.progress.unit, message: openFindings.length > 0 ? "Blocked by reviewer findings" : "Dependency failed" };
            node.updatedAt = failed.updatedAt;
          }
        }
        return this.#save(record, failed);
      }

      const batch = ready.slice(0, this.#options.maxParallelism);
      const started = clone(record.observation);
      const now = this.#options.identity.now();
      const contexts: AgentNodeExecutionContext[] = [];
      for (const node of batch) {
        const observed = started.nodeObservations.find((candidate) => candidate.nodeId === node.nodeId)!;
        const policy = this.#policies.get(node.modelPolicyRef);
        if (policy === undefined) throw new Error(`Agent node '${node.nodeId}' references unknown model policy '${node.modelPolicyRef}'`);
        let route: AgentModelRoute;
        const excluded = observed.attemptRoutes.map((attemptRoute) => attemptRoute.selectedModelId);
        try {
          route = routeAgentModel(this.#options.models, policy, node.modelRequirements, excluded);
        } catch {
          route = routeAgentModel(this.#options.models, policy, node.modelRequirements);
        }
        const attemptId = this.#options.identity.newId("attempt");
        observed.status = "running";
        observed.attemptIds.push(attemptId);
        observed.attemptRoutes.push(route);
        observed.progress = { completed: 0, total: 1, unit: "task", message: "Running" };
        observed.updatedAt = now;
        const dependencyIds = new Set(node.dependsOn);
        const persona = record.run.personas.find((candidate) => candidate.personaId === node.personaId)!;
        contexts.push({
          run: clone(record.run),
          node: clone(node),
          persona: clone(persona),
          route: clone(route),
          attemptId,
          dependencyOutputRefs: record.observation.nodeObservations
            .filter((candidate) => dependencyIds.has(candidate.nodeId))
            .flatMap((candidate) => candidate.outputRefs),
          sources: clone(record.observation.sources),
          intermediateArtifacts: clone(record.observation.intermediateArtifacts),
          findings: clone(record.observation.findings),
        });
      }
      started.status = "running";
      started.updatedAt = now;
      record = await this.#save(record, started);

      const results = await Promise.allSettled(contexts.map((context) => this.#executor.execute(clone(context))));
      const completed = clone(record.observation);
      const completedAt = this.#options.identity.now();
      let failedAny = false;
      let validationFailure: unknown;
      results.forEach((result, index) => {
        const context = contexts[index]!;
        const observed = completed.nodeObservations.find((candidate) => candidate.nodeId === context.node.nodeId)!;
        if (result.status === "rejected") {
          failedAny = true;
          observed.status = "failed";
          observed.progress = {
            completed: 0,
            total: 1,
            unit: "task",
            message: result.reason instanceof Error ? result.reason.message : String(result.reason),
          };
          observed.updatedAt = completedAt;
          return;
        }
        const beforeNode = clone(observed);
        const beforeSourcesLen = completed.sources.length;
        const beforeArtifactsLen = completed.intermediateArtifacts.length;
        const beforeHandoffsLen = completed.handoffs.length;
        const beforeFindings = clone(completed.findings);
        try {
          const output = result.value;
          if (output === null || typeof output !== "object") {
            throw new Error("Agent executor result must be an object");
          }
          requiredString(output.message, "Agent executor result message");
          if (output.usage === null || typeof output.usage !== "object") {
            throw new Error("Agent executor usage must be an object");
          }
          observed.usage = addUsage(observed.usage, output.usage);
          appendUnique(completed.sources, output.sources ?? [], (source) => source.sourceRef);
          appendUnique(completed.intermediateArtifacts, output.intermediateArtifacts ?? [], (artifact) => artifact.artifactRef);
          appendUnique(completed.findings, output.findings ?? [], (finding) => finding.findingId);
          if (exceedsBudget(context.node, observed.usage)) {
            failedAny = true;
            observed.status = "failed";
            observed.progress = { completed: 0, total: 1, unit: "task", message: "Node budget exceeded" };
            observed.updatedAt = completedAt;
            return;
          }
          observed.status = "succeeded";
          observed.progress = { completed: 1, total: 1, unit: "task", message: output.message };
          observed.outputRefs.push(...(output.outputRefs ?? []));
          observed.updatedAt = completedAt;
          appendUnique(completed.handoffs, output.handoffs ?? [], (handoff) => handoff.handoffId);
          const resolved = new Set(output.resolvedFindingIds ?? []);
          for (const finding of completed.findings) {
            if (resolved.has(finding.findingId)) finding.status = "resolved";
          }
          if (resolved.size !== (output.resolvedFindingIds ?? []).length) throw new Error("resolvedFindingIds must be unique");
          for (const findingId of resolved) {
            if (!completed.findings.some((finding) => finding.findingId === findingId)) throw new Error(`Agent executor resolved unknown finding '${findingId}'`);
          }
        } catch (error) {
          // Roll back partial evidence mutations for the invalid node result so
          // the failed observation passes contract validation cleanly.
          Object.assign(observed, beforeNode);
          completed.sources.length = beforeSourcesLen;
          completed.intermediateArtifacts.length = beforeArtifactsLen;
          completed.handoffs.length = beforeHandoffsLen;
          completed.findings = beforeFindings;
          failedAny = true;
          validationFailure ??= error;
          observed.status = "failed";
          observed.progress = {
            completed: 0,
            total: 1,
            unit: "task",
            message: formatValidationFailure(error),
          };
          observed.updatedAt = completedAt;
        }
      });

      if (validationFailure !== undefined) {
        for (const node of completed.nodeObservations) {
          if (node.status === "blocked" || node.status === "queued") {
            node.status = "cancelled";
            node.progress = {
              completed: node.progress.completed,
              total: node.progress.total,
              unit: node.progress.unit,
              message: `${OUTPUT_VALIDATION_FAILURE_CODE}: Cancelled due to upstream output validation error`,
            };
            node.updatedAt = completedAt;
          }
        }
        completed.status = "failed";
        completed.updatedAt = completedAt;
        try {
          validateAgentRunObservation(completed, record.run);
          return await this.#save(record, completed);
        } catch (persistError) {
          return this.#persistBatchValidationFailure(record, contexts, completedAt, persistError);
        }
      }

      completed.status = failedAny ? "partial" : "running";
      completed.updatedAt = completedAt;
      try {
        validateAgentRunObservation(completed, record.run);
        record = await this.#save(record, completed);
      } catch (error) {
        return this.#persistBatchValidationFailure(record, contexts, completedAt, error);
      }
    }
    return record;
  }

  async #persistBatchValidationFailure(
    record: AgentOrchestrationRecord,
    contexts: readonly AgentNodeExecutionContext[],
    failedAt: string,
    error: unknown,
  ): Promise<AgentOrchestrationRecord> {
    const failed = clone(record.observation);
    const activeNodeIds = new Set(contexts.map((context) => context.node.nodeId));
    const message = formatValidationFailure(error);
    for (const node of failed.nodeObservations) {
      if (activeNodeIds.has(node.nodeId) || node.status === "running") {
        node.status = "failed";
        node.progress = {
          completed: node.progress.completed,
          total: node.progress.total,
          unit: node.progress.unit,
          message,
        };
        node.updatedAt = failedAt;
      } else if (node.status === "blocked" || node.status === "queued") {
        node.status = "cancelled";
        node.progress = {
          completed: node.progress.completed,
          total: node.progress.total,
          unit: node.progress.unit,
          message: `${OUTPUT_VALIDATION_FAILURE_CODE}: Cancelled due to output validation error`,
        };
        node.updatedAt = failedAt;
      }
    }
    failed.status = "failed";
    failed.updatedAt = failedAt;
    return this.#save(record, failed);
  }

  async #save(
    record: AgentOrchestrationRecord,
    observation: AgentRunObservation,
  ): Promise<AgentOrchestrationRecord> {
    return this.#store.saveObservation({
      projectId: record.projectId,
      runId: record.run.runId,
      expectedVersion: record.observationVersion,
      observation,
      actorId: this.#options.actorId,
      idempotencyKey: `agent-orchestration:${record.run.runId}:observation:${record.observationVersion + 1}`,
    });
  }
}
