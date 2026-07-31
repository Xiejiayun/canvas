export const DIAGRAM_TYPES = [
  "architecture",
  "class",
  "activity",
  "state-machine",
  "use-case",
  "component",
  "deployment",
  "object",
  "package",
  "composite-structure",
  "communication",
  "sequence",
  "brainstorm",
  "mindmap",
  "flowchart",
] as const;

export type DiagramType = typeof DIAGRAM_TYPES[number];

export const DIAGRAM_NODE_TYPES = [
  "box",
  "boundary",
  "actor",
  "client",
  "web-app",
  "api-gateway",
  "service",
  "database",
  "cache",
  "queue",
  "external-service",
  "decision",
  "lifeline",
  "class",
  "interface",
  "enumeration",
  "initial-node",
  "activity-final",
  "action",
  "decision-node",
  "merge-node",
  "fork-node",
  "join-node",
  "object-node",
  "initial-state",
  "final-state",
  "state",
  "composite-state",
  "choice-pseudostate",
  "use-case",
  "component",
  "provided-interface",
  "required-interface",
  "component-port",
  "artifact",
  "device",
  "execution-environment",
  "deployment-artifact",
  "deployed-component",
  "object-instance",
  "anonymous-object",
  "package",
  "model-package",
  "part",
  "composite-port",
  "collaboration-use",
  "communication-lifeline",
  "root-topic",
  "topic",
  "subtopic",
  "insight",
  "tag",
  "process",
  "start",
  "subprocess",
  "document",
  "data",
  "input-output",
  "off-page-reference",
] as const;

export type DiagramNodeType = typeof DIAGRAM_NODE_TYPES[number];

export function isDiagramNodeType(value: unknown): value is DiagramNodeType {
  return typeof value === "string" && (DIAGRAM_NODE_TYPES as readonly string[]).includes(value);
}

export const DIAGRAM_TYPE_LABELS: Record<DiagramType, string> = {
  architecture: "Architecture",
  class: "Class",
  activity: "Activity",
  "state-machine": "State machine",
  "use-case": "Use case",
  component: "Component",
  deployment: "Deployment",
  object: "Object",
  package: "Package",
  "composite-structure": "Composite structure",
  communication: "Communication",
  sequence: "Sequence",
  brainstorm: "Brainstorm",
  mindmap: "Mind map",
  flowchart: "Flowchart",
};

export function isDiagramType(value: unknown): value is DiagramType {
  return typeof value === "string" && (DIAGRAM_TYPES as readonly string[]).includes(value);
}

const INTENT_RULES: ReadonlyArray<readonly [DiagramType, RegExp]> = [
  ["composite-structure", /composite[ -]structure|internal structure|组合结构/i],
  ["state-machine", /state[ -]machine|statechart|状态机|状态图/i],
  ["use-case", /use[ -]case|用例/i],
  ["communication", /communication diagram|collaboration diagram|通信图|协作图/i],
  ["class", /class diagram|uml class|类图/i],
  ["activity", /activity diagram|uml activity|活动图/i],
  ["component", /component diagram|uml component|组件图/i],
  ["deployment", /deployment diagram|uml deployment|部署图/i],
  ["object", /object diagram|uml object|对象图/i],
  ["package", /package diagram|uml package|包图/i],
  ["sequence", /sequence diagram|sequence|时序图|序列图/i],
  ["brainstorm", /brainstorm|头脑风暴|脑暴/i],
  ["mindmap", /mind[ -]?map|思维导图/i],
  ["architecture", /architecture|架构图|架构/i],
  ["flowchart", /flow[ -]?chart|process flow|\bflow\b|流程图|流程/i],
];

export function diagramTypeForIntent(intent: string): DiagramType | undefined {
  return INTENT_RULES.find(([, pattern]) => pattern.test(intent))?.[0];
}
