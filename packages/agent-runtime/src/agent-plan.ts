import {
  validateAgentRun,
  type AgentModelRequirement,
  type AgentPhase,
  type AgentPhaseNode,
  type AgentRun,
  type RecipeBudgets,
  type ToolCapability,
} from "@societas/agent-lifecycle-contracts";

export interface CreateAgentRunPlanInput {
  runId: string;
  generationId: string;
  recipeId: string;
  routerId: string;
  modelPolicyRef: string;
  createdAt: string;
  budgets: RecipeBudgets;
  dataClass: AgentModelRequirement["dataClass"];
}

const AUTHORIZED_PHASES: AgentPhase[] = [
  "interpret", "spec", "code", "build", "critique", "repair", "package",
];

function node(input: {
  nodeId: string;
  parentNodeId?: string;
  phase: AgentPhase;
  role: AgentPhaseNode["role"];
  personaId: string;
  objective: string;
  dependsOn: string[];
  outputs: string[];
  capabilities: ToolCapability[];
  modelCapabilities: AgentModelRequirement["capabilities"];
  plan: CreateAgentRunPlanInput;
  reviewSubjectNodeIds?: string[];
}): AgentPhaseNode {
  return {
    nodeId: input.nodeId,
    ...(input.parentNodeId === undefined ? {} : { parentNodeId: input.parentNodeId }),
    phase: input.phase,
    role: input.role,
    personaId: input.personaId,
    objective: input.objective,
    dependsOn: [...input.dependsOn],
    inputs: input.dependsOn.map((dependency) => `${dependency}:output`),
    outputs: [...input.outputs],
    sourceRefs: [],
    capabilities: [...input.capabilities],
    budgets: structuredClone(input.plan.budgets),
    modelPolicyRef: input.plan.modelPolicyRef,
    modelRequirements: {
      capabilities: [...input.modelCapabilities],
      minimumContextTokens: 32_000,
      dataClass: input.plan.dataClass,
    },
    reviewSubjectNodeIds: [...(input.reviewSubjectNodeIds ?? [])],
    idempotencyKey: `${input.plan.runId}:${input.nodeId}`,
  };
}

/** A bounded default swarm: two specialists run in parallel, then operator, review, one repair, and final review/package. */
export function createDefaultAgentRunPlan(input: CreateAgentRunPlanInput): AgentRun {
  const run: AgentRun = {
    runId: input.runId,
    generationId: input.generationId,
    recipeId: input.recipeId,
    providerId: input.routerId,
    rootNodeId: "planner",
    personas: [
      { personaId: "planner", role: "planner", name: "Planner", description: "Decomposes the request into bounded work", capabilityTags: ["planning", "dependencies"] },
      { personaId: "strategist", role: "strategist", name: "Strategist", description: "Turns intent into an execution strategy", capabilityTags: ["strategy", "requirements"] },
      { personaId: "research-specialist", role: "specialist", name: "Research specialist", description: "Collects and synthesizes source evidence", capabilityTags: ["research", "sources"] },
      { personaId: "build-specialist", role: "specialist", name: "Build specialist", description: "Produces the primary candidate work", capabilityTags: ["coding", "artifacts"] },
      { personaId: "operator", role: "operator", name: "Atomic operator", description: "Combines declared outputs without expanding scope", capabilityTags: ["tool_use", "atomicity"] },
      { personaId: "reviewer", role: "reviewer", name: "Reviewer", description: "Checks evidence and records blocking findings", capabilityTags: ["review", "evidence"] },
      { personaId: "repair-specialist", role: "specialist", name: "Repair specialist", description: "Repairs reviewer findings within the bounded policy", capabilityTags: ["repair", "coding"] },
    ],
    modelPolicyRefs: [input.modelPolicyRef],
    maxRepairAttempts: 1,
    phaseDag: [],
    status: "planned",
    createdAt: input.createdAt,
  };
  run.phaseDag = [
    node({ nodeId: "planner", phase: "interpret", role: "planner", personaId: "planner", objective: "Interpret the request and declare the work breakdown", dependsOn: [], outputs: ["work-plan"], capabilities: ["read_context"], modelCapabilities: ["reasoning", "structured_output"], plan: input }),
    node({ nodeId: "strategist", parentNodeId: "planner", phase: "spec", role: "strategist", personaId: "strategist", objective: "Define the execution strategy and success criteria", dependsOn: ["planner"], outputs: ["strategy"], capabilities: ["read_context", "propose_spec"], modelCapabilities: ["reasoning", "structured_output"], plan: input }),
    node({ nodeId: "research", parentNodeId: "strategist", phase: "spec", role: "specialist", personaId: "research-specialist", objective: "Collect source-backed evidence for the strategy", dependsOn: ["strategist"], outputs: ["research"], capabilities: ["read_context", "propose_spec"], modelCapabilities: ["research", "long_context", "structured_output"], plan: input }),
    node({ nodeId: "build", parentNodeId: "strategist", phase: "code", role: "specialist", personaId: "build-specialist", objective: "Produce the primary candidate artifact", dependsOn: ["strategist"], outputs: ["candidate"], capabilities: ["read_context", "propose_code"], modelCapabilities: ["coding", "tool_use", "structured_output"], plan: input }),
    node({ nodeId: "operate", parentNodeId: "planner", phase: "build", role: "operator", personaId: "operator", objective: "Combine specialist outputs through declared atomic operations", dependsOn: ["research", "build"], outputs: ["assembled-candidate"], capabilities: ["read_context", "run_executor_policy"], modelCapabilities: ["reasoning", "tool_use", "structured_output"], plan: input }),
    node({ nodeId: "review", parentNodeId: "planner", phase: "critique", role: "reviewer", personaId: "reviewer", objective: "Review the assembled candidate and record evidence-linked findings", dependsOn: ["operate"], outputs: ["review-findings"], capabilities: ["read_context"], modelCapabilities: ["reasoning", "long_context", "structured_output"], plan: input, reviewSubjectNodeIds: ["operate"] }),
    node({ nodeId: "repair", parentNodeId: "planner", phase: "repair", role: "specialist", personaId: "repair-specialist", objective: "Repair blocking reviewer findings without expanding scope", dependsOn: ["review"], outputs: ["repaired-candidate"], capabilities: ["read_context", "propose_code"], modelCapabilities: ["coding", "reasoning", "tool_use"], plan: input }),
    node({ nodeId: "verify-repair", parentNodeId: "planner", phase: "critique", role: "reviewer", personaId: "reviewer", objective: "Verify the bounded repair or confirm that repair was unnecessary", dependsOn: ["repair"], outputs: ["final-review"], capabilities: ["read_context"], modelCapabilities: ["reasoning", "structured_output"], plan: input, reviewSubjectNodeIds: ["repair"] }),
    node({ nodeId: "package", parentNodeId: "planner", phase: "package", role: "operator", personaId: "operator", objective: "Package the reviewed outputs and complete lineage", dependsOn: ["verify-repair"], outputs: ["final-output"], capabilities: ["read_context", "run_executor_policy"], modelCapabilities: ["tool_use", "structured_output"], plan: input }),
  ];
  validateAgentRun(run, AUTHORIZED_PHASES);
  return run;
}

export const DEFAULT_AGENT_RUN_PHASES = Object.freeze([...AUTHORIZED_PHASES]);
