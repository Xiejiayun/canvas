import { AgentLifecycleValidationError } from "./errors.js";
import type {
  AgentBudgetUsage,
  AgentCandidateReadiness,
  AgentDataClass,
  AgentModelCapability,
  AgentModelPolicy,
  AgentModelRequirement,
  AgentModelRoute,
  AgentNodeObservation,
  AgentPhaseNode,
  AgentRun,
  AgentRunObservation,
  AgentWorkStatus,
  CuratedModel,
  ReviewerFinding,
} from "./contracts.js";

type Rec = Record<string, unknown>;

const HASH = /^sha256:[a-f0-9]{64}$/u;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;
const MODEL_CAPABILITIES = new Set<AgentModelCapability>([
  "reasoning", "coding", "vision", "research", "tool_use", "structured_output", "long_context",
]);
const DATA_CLASSES = new Set<AgentDataClass>(["public", "project_private", "restricted"]);
const WORK_STATUSES = new Set<AgentWorkStatus>([
  "blocked", "queued", "running", "succeeded", "failed", "cancelled", "skipped",
]);
const RUN_STATUSES = new Set(["planned", "running", "partial", "succeeded", "failed", "cancelled"]);

function fail(path: string, message: string): never {
  throw new AgentLifecycleValidationError("invalid_value", path, message);
}

function object(value: unknown, path: string): Rec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, "must be an object");
  return value as Rec;
}

function closed(value: Rec, keys: readonly string[], path: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${path}.${key}`, "is not allowed");
}

function string(value: Rec, key: string, path: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) fail(`${path}.${key}`, "must be a non-empty string");
  return field;
}

function integer(value: Rec, key: string, path: string, minimum = 0): number {
  const field = value[key];
  if (!Number.isSafeInteger(field) || Number(field) < minimum) fail(`${path}.${key}`, `must be a safe integer >= ${minimum}`);
  return field as number;
}

function boolean(value: Rec, key: string, path: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") fail(`${path}.${key}`, "must be a boolean");
  return field;
}

function strings(value: Rec, key: string, path: string, unique = true): string[] {
  const field = value[key];
  if (!Array.isArray(field) || field.some((item) => typeof item !== "string" || item.length === 0)) {
    fail(`${path}.${key}`, "must contain non-empty strings");
  }
  if (unique && new Set(field).size !== field.length) fail(`${path}.${key}`, "must not contain duplicates");
  return field as string[];
}

function enumStrings<T extends string>(value: Rec, key: string, allowed: ReadonlySet<T>, path: string): T[] {
  const items = strings(value, key, path);
  items.forEach((item, index) => { if (!allowed.has(item as T)) fail(`${path}.${key}[${index}]`, "is unsupported"); });
  return items as T[];
}

function iso(value: Rec, key: string, path: string): string {
  const field = string(value, key, path);
  if (!ISO_DATE_TIME.test(field) || !Number.isFinite(Date.parse(field))) fail(`${path}.${key}`, "must be an ISO-8601 UTC date-time");
  return field;
}

function digest(value: Rec, key: string, path: string): string {
  const field = string(value, key, path);
  if (!HASH.test(field)) fail(`${path}.${key}`, "must be a canonical sha256 digest");
  return field;
}

export function validateAgentModelRequirement(value: unknown, path = "$"): asserts value is AgentModelRequirement {
  const requirement = object(value, path);
  closed(requirement, ["capabilities", "minimumContextTokens", "dataClass"], path);
  enumStrings(requirement, "capabilities", MODEL_CAPABILITIES, path);
  integer(requirement, "minimumContextTokens", path, 1);
  const dataClass = string(requirement, "dataClass", path);
  if (!DATA_CLASSES.has(dataClass as AgentDataClass)) fail(`${path}.dataClass`, "is unsupported");
}

export function validateCuratedModel(value: unknown, path = "$"): asserts value is CuratedModel {
  const model = object(value, path);
  closed(model, ["modelId", "providerId", "displayName", "capabilities", "contextTokens", "allowedDataClasses", "enabled"], path);
  string(model, "modelId", path);
  string(model, "providerId", path);
  string(model, "displayName", path);
  enumStrings(model, "capabilities", MODEL_CAPABILITIES, path);
  integer(model, "contextTokens", path, 1);
  const dataClasses = enumStrings(model, "allowedDataClasses", DATA_CLASSES, path);
  if (dataClasses.length === 0) fail(`${path}.allowedDataClasses`, "must not be empty");
  boolean(model, "enabled", path);
}

export function validateAgentModelPolicy(value: unknown, path = "$"): asserts value is AgentModelPolicy {
  const policy = object(value, path);
  closed(policy, ["policyId", "allowedModelIds", "preferredModelIds", "fallbackModelIds", "allowCrossProviderFallback"], path);
  string(policy, "policyId", path);
  const allowed = strings(policy, "allowedModelIds", path);
  if (allowed.length === 0) fail(`${path}.allowedModelIds`, "must not be empty");
  const allowedSet = new Set(allowed);
  for (const key of ["preferredModelIds", "fallbackModelIds"] as const) {
    strings(policy, key, path).forEach((modelId, index) => {
      if (!allowedSet.has(modelId)) fail(`${path}.${key}[${index}]`, "must be allowed by the policy");
    });
  }
  boolean(policy, "allowCrossProviderFallback", path);
}

function modelCanRun(model: CuratedModel, requirement: AgentModelRequirement): boolean {
  const capabilities = new Set(model.capabilities);
  return model.enabled
    && model.contextTokens >= requirement.minimumContextTokens
    && model.allowedDataClasses.includes(requirement.dataClass)
    && requirement.capabilities.every((capability) => capabilities.has(capability));
}

/** Deterministic policy-first routing. Plans reference a policy and capabilities, never a provider. */
export function routeAgentModel(
  registry: readonly CuratedModel[],
  policy: AgentModelPolicy,
  requirement: AgentModelRequirement,
  excludedModelIds: readonly string[] = [],
): AgentModelRoute {
  validateAgentModelPolicy(policy);
  validateAgentModelRequirement(requirement);
  const byId = new Map<string, CuratedModel>();
  registry.forEach((model, index) => {
    validateCuratedModel(model, `$.registry[${index}]`);
    if (byId.has(model.modelId)) fail(`$.registry[${index}].modelId`, "must be unique");
    byId.set(model.modelId, model);
  });
  policy.allowedModelIds.forEach((modelId, index) => {
    if (!byId.has(modelId)) fail(`$.policy.allowedModelIds[${index}]`, "is absent from the registry");
  });
  const excluded = new Set(excludedModelIds);
  const preference = [...policy.preferredModelIds, ...policy.allowedModelIds.filter((id) => !policy.preferredModelIds.includes(id))];
  const selected = preference.map((id) => byId.get(id)!).find((model) => !excluded.has(model.modelId) && modelCanRun(model, requirement));
  if (selected === undefined) fail("$.requirement", "has no eligible model under the policy");
  const fallbacks = policy.fallbackModelIds
    .map((id) => byId.get(id)!)
    .filter((model) => model.modelId !== selected.modelId && !excluded.has(model.modelId) && modelCanRun(model, requirement))
    .filter((model) => policy.allowCrossProviderFallback || model.providerId === selected.providerId)
    .map((model) => model.modelId);
  return {
    policyId: policy.policyId,
    selectedModelId: selected.modelId,
    selectedProviderId: selected.providerId,
    fallbackModelIds: fallbacks,
  };
}

function validateUsage(value: unknown, path: string): AgentBudgetUsage {
  const usage = object(value, path);
  closed(usage, ["inputTokens", "outputTokens", "costMicros", "wallClockMs"], path);
  integer(usage, "inputTokens", path);
  integer(usage, "outputTokens", path);
  integer(usage, "costMicros", path);
  integer(usage, "wallClockMs", path);
  return usage as unknown as AgentBudgetUsage;
}

function validateNodeObservation(value: unknown, path: string): AgentNodeObservation {
  const observation = object(value, path);
  closed(observation, ["nodeId", "status", "attemptIds", "attemptRoutes", "progress", "usage", "outputRefs", "updatedAt"], path);
  string(observation, "nodeId", path);
  const status = string(observation, "status", path);
  if (!WORK_STATUSES.has(status as AgentWorkStatus)) fail(`${path}.status`, "is unsupported");
  const attemptIds = strings(observation, "attemptIds", path);
  if (!Array.isArray(observation["attemptRoutes"])) fail(`${path}.attemptRoutes`, "must be an array");
  const attemptRoutes = observation["attemptRoutes"].map((value, index) => {
    const routePath = `${path}.attemptRoutes[${index}]`;
    const route = object(value, routePath);
    closed(route, ["policyId", "selectedModelId", "selectedProviderId", "fallbackModelIds"], routePath);
    string(route, "policyId", routePath);
    string(route, "selectedModelId", routePath);
    string(route, "selectedProviderId", routePath);
    strings(route, "fallbackModelIds", routePath);
    return route;
  });
  if (attemptRoutes.length !== attemptIds.length) fail(`${path}.attemptRoutes`, "must align one-to-one with attemptIds");
  const progress = object(observation["progress"], `${path}.progress`);
  closed(progress, ["completed", "total", "unit", "message"], `${path}.progress`);
  const completed = integer(progress, "completed", `${path}.progress`);
  const total = integer(progress, "total", `${path}.progress`);
  if (completed > total) fail(`${path}.progress.completed`, "must not exceed total");
  string(progress, "unit", `${path}.progress`);
  string(progress, "message", `${path}.progress`);
  validateUsage(observation["usage"], `${path}.usage`);
  strings(observation, "outputRefs", path);
  iso(observation, "updatedAt", path);
  return observation as unknown as AgentNodeObservation;
}

function validateFinding(value: unknown, path: string): ReviewerFinding {
  const finding = object(value, path);
  closed(finding, ["findingId", "reviewerNodeId", "subjectNodeId", "severity", "status", "summary", "evidenceRefs", "repairAttempt", "createdAt"], path);
  string(finding, "findingId", path);
  string(finding, "reviewerNodeId", path);
  string(finding, "subjectNodeId", path);
  if (!["blocker", "major", "minor", "info"].includes(string(finding, "severity", path))) fail(`${path}.severity`, "is unsupported");
  if (!["open", "resolved", "waived"].includes(string(finding, "status", path))) fail(`${path}.status`, "is unsupported");
  string(finding, "summary", path);
  strings(finding, "evidenceRefs", path);
  integer(finding, "repairAttempt", path);
  iso(finding, "createdAt", path);
  return finding as unknown as ReviewerFinding;
}

export function validateAgentRunObservation(
  value: unknown,
  run: AgentRun,
): asserts value is AgentRunObservation {
  const observation = object(value, "$");
  closed(observation, ["runId", "status", "nodeObservations", "sources", "intermediateArtifacts", "handoffs", "findings", "updatedAt"], "$");
  if (string(observation, "runId", "$") !== run.runId) fail("$.runId", "must match AgentRun.runId");
  if (!RUN_STATUSES.has(string(observation, "status", "$"))) fail("$.status", "is unsupported");
  const nodes = new Map(run.phaseDag.map((node) => [node.nodeId, node]));
  const rawNodeObservations = observation["nodeObservations"];
  if (!Array.isArray(rawNodeObservations)) fail("$.nodeObservations", "must be an array");
  const observed = rawNodeObservations.map((item, index) => validateNodeObservation(item, `$.nodeObservations[${index}]`));
  if (observed.length !== nodes.size || new Set(observed.map((item) => item.nodeId)).size !== observed.length) {
    fail("$.nodeObservations", "must contain each run node exactly once");
  }
  observed.forEach((item, index) => { if (!nodes.has(item.nodeId)) fail(`$.nodeObservations[${index}].nodeId`, "is not declared by the run"); });
  observed.forEach((item, index) => {
    if (item.nodeId !== run.phaseDag[index]?.nodeId) fail(`$.nodeObservations[${index}].nodeId`, "must follow the AgentRun node order");
    if (item.status === "skipped" && run.phaseDag[index]?.phase !== "repair") fail(`$.nodeObservations[${index}].status`, "only a repair node may be skipped");
    item.attemptRoutes.forEach((route, routeIndex) => {
      if (route.policyId !== run.phaseDag[index]?.modelPolicyRef) fail(`$.nodeObservations[${index}].attemptRoutes[${routeIndex}].policyId`, "must match the node model policy");
    });
  });

  const validateLinkedArray = (
    key: "sources" | "intermediateArtifacts" | "handoffs",
    keys: readonly string[],
    nodeFields: readonly string[],
  ): Rec[] => {
    const raw = observation[key];
    if (!Array.isArray(raw)) fail(`$.${key}`, "must be an array");
    return raw.map((item, index) => {
      const path = `$.${key}[${index}]`;
      const record = object(item, path);
      closed(record, keys, path);
      keys.forEach((field) => {
        if (field === "sourceRefs" || field === "artifactRefs") strings(record, field, path);
        else if (field === "createdAt") iso(record, field, path);
        else if (field === "contentHash") digest(record, field, path);
        else string(record, field, path);
      });
      nodeFields.forEach((field) => { if (!nodes.has(record[field] as string)) fail(`${path}.${field}`, "is not declared by the run"); });
      return record;
    });
  };
  const sources = validateLinkedArray("sources", ["sourceRef", "nodeId", "uri", "title", "contentHash"], ["nodeId"]);
  const artifacts = validateLinkedArray("intermediateArtifacts", ["artifactRef", "nodeId", "attemptId", "kind", "contentHash", "createdAt"], ["nodeId"]);
  const handoffs = validateLinkedArray("handoffs", ["handoffId", "fromNodeId", "toNodeId", "summary", "sourceRefs", "artifactRefs", "createdAt"], ["fromNodeId", "toNodeId"]);
  const uniqueBy = (items: readonly Rec[], key: string, path: string): Set<string> => {
    const ids = items.map((item) => item[key] as string);
    if (new Set(ids).size !== ids.length) fail(path, `${key} must be unique`);
    return new Set(ids);
  };
  const sourceRefs = uniqueBy(sources, "sourceRef", "$.sources");
  const artifactRefs = uniqueBy(artifacts, "artifactRef", "$.intermediateArtifacts");
  uniqueBy(handoffs, "handoffId", "$.handoffs");
  observed.forEach((nodeObservation, index) => nodeObservation.outputRefs.forEach((artifactRef, outputIndex) => {
    const artifact = artifacts.find((item) => item["artifactRef"] === artifactRef);
    if (artifact === undefined) fail(`$.nodeObservations[${index}].outputRefs[${outputIndex}]`, "does not reference an intermediate artifact");
    if (artifact["nodeId"] !== nodeObservation.nodeId) fail(`$.nodeObservations[${index}].outputRefs[${outputIndex}]`, "belongs to another node");
  }));
  artifacts.forEach((artifact, index) => {
    const nodeObservation = observed.find((item) => item.nodeId === artifact["nodeId"]);
    if (!nodeObservation?.attemptIds.includes(artifact["attemptId"] as string)) fail(`$.intermediateArtifacts[${index}].attemptId`, "is not an Attempt of the artifact node");
  });
  handoffs.forEach((handoff, index) => {
    const target = nodes.get(handoff["toNodeId"] as string)!;
    if (!target.dependsOn.includes(handoff["fromNodeId"] as string)) fail(`$.handoffs[${index}].fromNodeId`, "must be a dependency of the handoff target");
    (handoff["sourceRefs"] as string[]).forEach((sourceRef, refIndex) => {
      if (!sourceRefs.has(sourceRef)) fail(`$.handoffs[${index}].sourceRefs[${refIndex}]`, "is unknown");
    });
    (handoff["artifactRefs"] as string[]).forEach((artifactRef, refIndex) => {
      if (!artifactRefs.has(artifactRef)) fail(`$.handoffs[${index}].artifactRefs[${refIndex}]`, "is unknown");
    });
  });

  const rawFindings = observation["findings"];
  if (!Array.isArray(rawFindings)) fail("$.findings", "must be an array");
  const findings = rawFindings.map((item, index) => validateFinding(item, `$.findings[${index}]`));
  if (new Set(findings.map((finding) => finding.findingId)).size !== findings.length) fail("$.findings", "findingId must be unique");
  findings.forEach((finding, index) => {
    const reviewer = nodes.get(finding.reviewerNodeId);
    if (reviewer?.role !== "reviewer") fail(`$.findings[${index}].reviewerNodeId`, "must reference a reviewer node");
    if (!nodes.has(finding.subjectNodeId)) fail(`$.findings[${index}].subjectNodeId`, "is not declared by the run");
    if (!reviewer.reviewSubjectNodeIds.includes(finding.subjectNodeId)) fail(`$.findings[${index}].subjectNodeId`, "is not assigned to this reviewer");
    if (finding.repairAttempt > run.maxRepairAttempts) fail(`$.findings[${index}].repairAttempt`, "exceeds the run repair limit");
  });
  iso(observation, "updatedAt", "$");
}

const RUN_TRANSITIONS = new Map([
  ["planned", new Set(["planned", "running", "failed", "cancelled"])],
  ["running", new Set(["running", "partial", "succeeded", "failed", "cancelled"])],
  ["partial", new Set(["partial", "running", "succeeded", "failed", "cancelled"])],
  ["succeeded", new Set(["succeeded"])],
  ["failed", new Set(["failed"])],
  ["cancelled", new Set(["cancelled"])],
]);

const NODE_TRANSITIONS = new Map<AgentWorkStatus, ReadonlySet<AgentWorkStatus>>([
  ["blocked", new Set(["blocked", "queued", "running", "succeeded", "failed", "cancelled", "skipped"])],
  ["queued", new Set(["queued", "running", "succeeded", "failed", "cancelled", "skipped"])],
  ["running", new Set(["running", "succeeded", "failed", "cancelled"])],
  ["succeeded", new Set(["succeeded"])],
  ["failed", new Set(["failed", "queued", "running", "succeeded", "cancelled"])],
  ["cancelled", new Set(["cancelled"])],
  ["skipped", new Set(["skipped"])],
]);

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Rec;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function assertPrefix(previous: readonly string[], next: readonly string[], path: string): void {
  if (previous.length > next.length || previous.some((value, index) => next[index] !== value)) {
    fail(path, "must preserve prior entries in order");
  }
}

function assertAppendOnly<T extends Rec>(
  previous: readonly T[],
  next: readonly T[],
  identity: keyof T,
  path: string,
): void {
  if (previous.length > next.length) fail(path, "must be append-only");
  previous.forEach((item, index) => {
    if (next[index]?.[identity] !== item[identity] || canonical(next[index]) !== canonical(item)) {
      fail(`${path}[${index}]`, "must preserve prior evidence in order");
    }
  });
}

/** Every observation revision preserves earlier Attempts and evidence; retry appends rather than overwrites. */
export function validateAgentRunObservationTransition(
  previous: AgentRunObservation,
  next: AgentRunObservation,
  run: AgentRun,
): void {
  validateAgentRunObservation(previous, run);
  validateAgentRunObservation(next, run);
  if (canonical(previous) === canonical(next)) fail("$", "must change the observation");
  if (Date.parse(next.updatedAt) < Date.parse(previous.updatedAt)) fail("$.updatedAt", "must not move backwards");
  if (!RUN_TRANSITIONS.get(previous.status)?.has(next.status)) fail("$.status", `cannot transition from ${previous.status} to ${next.status}`);
  if (previous.status === "succeeded" || previous.status === "failed" || previous.status === "cancelled") {
    fail("$.status", `terminal ${previous.status} observation is immutable`);
  }

  previous.nodeObservations.forEach((prior, index) => {
    const current = next.nodeObservations[index]!;
    const path = `$.nodeObservations[${index}]`;
    if (!NODE_TRANSITIONS.get(prior.status)?.has(current.status)) fail(`${path}.status`, `cannot transition from ${prior.status} to ${current.status}`);
    if (Date.parse(current.updatedAt) < Date.parse(prior.updatedAt)) fail(`${path}.updatedAt`, "must not move backwards");
    if ((prior.status === "succeeded" || prior.status === "cancelled" || prior.status === "skipped") && canonical(prior) !== canonical(current)) {
      fail(path, `terminal ${prior.status} node observation is immutable`);
    }
    assertPrefix(prior.attemptIds, current.attemptIds, `${path}.attemptIds`);
    assertAppendOnly(prior.attemptRoutes as unknown as Rec[], current.attemptRoutes as unknown as Rec[], "selectedModelId", `${path}.attemptRoutes`);
    assertPrefix(prior.outputRefs, current.outputRefs, `${path}.outputRefs`);
    const retryStarted = prior.status === "failed" && current.attemptIds.length > prior.attemptIds.length;
    if (!retryStarted && current.progress.completed < prior.progress.completed) {
      fail(`${path}.progress.completed`, "must not regress within one Attempt");
    }
    if (
      current.usage.inputTokens < prior.usage.inputTokens
      || current.usage.outputTokens < prior.usage.outputTokens
      || current.usage.costMicros < prior.usage.costMicros
      || current.usage.wallClockMs < prior.usage.wallClockMs
    ) fail(`${path}.usage`, "must be cumulative");
  });

  assertAppendOnly(previous.sources as unknown as Rec[], next.sources as unknown as Rec[], "sourceRef", "$.sources");
  assertAppendOnly(previous.intermediateArtifacts as unknown as Rec[], next.intermediateArtifacts as unknown as Rec[], "artifactRef", "$.intermediateArtifacts");
  assertAppendOnly(previous.handoffs as unknown as Rec[], next.handoffs as unknown as Rec[], "handoffId", "$.handoffs");
  const nextFindings = new Map(next.findings.map((finding) => [finding.findingId, finding]));
  previous.findings.forEach((finding, index) => {
    if (next.findings[index]?.findingId !== finding.findingId) fail(`$.findings[${index}]`, "must preserve prior finding order");
    const current = nextFindings.get(finding.findingId);
    if (current === undefined) fail(`$.findings[${index}]`, "must preserve prior findings");
    const { status: _previousStatus, ...previousIdentity } = finding;
    const { status: _nextStatus, ...nextIdentity } = current;
    if (canonical(previousIdentity) !== canonical(nextIdentity)) fail(`$.findings[${index}]`, "immutable finding evidence changed");
    if (finding.status !== current.status && !(finding.status === "open" && (current.status === "resolved" || current.status === "waived"))) {
      fail(`$.findings[${index}].status`, `cannot transition from ${finding.status} to ${current.status}`);
    }
  });
}

function budgetExceeded(node: AgentPhaseNode, observation: AgentNodeObservation): boolean {
  return observation.usage.inputTokens + observation.usage.outputTokens > node.budgets.maxTokens
    || observation.usage.costMicros > node.budgets.maxCostMicros
    || observation.usage.wallClockMs > node.budgets.maxWallClockMs;
}

/** Candidate output is reviewable only when all planned work succeeded, budgets held, and no open hard review finding remains. */
export function evaluateAgentCandidateReadiness(
  run: AgentRun,
  observation: AgentRunObservation,
): AgentCandidateReadiness {
  validateAgentRunObservation(observation, run);
  const observationByNode = new Map(observation.nodeObservations.map((item) => [item.nodeId, item]));
  const blockingNodeIds = run.phaseDag
    .filter((node) => !["succeeded", "skipped"].includes(observationByNode.get(node.nodeId)?.status ?? ""))
    .map((node) => node.nodeId);
  const budgetExceededNodeIds = run.phaseDag
    .filter((node) => budgetExceeded(node, observationByNode.get(node.nodeId)!))
    .map((node) => node.nodeId);
  const blockingFindingIds = observation.findings
    .filter((finding) => finding.status !== "resolved" && (finding.severity === "blocker" || finding.severity === "major"))
    .map((finding) => finding.findingId);
  return observation.status === "succeeded" && blockingNodeIds.length === 0 && blockingFindingIds.length === 0 && budgetExceededNodeIds.length === 0
    ? { ready: true }
    : { ready: false, runStatus: observation.status, blockingNodeIds, blockingFindingIds, budgetExceededNodeIds };
}
