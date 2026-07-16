import type { AgentTask } from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";

export interface BoardBase {
  snapshotId: ID;
  boardSequence: number;
}

export type CreateAgentTaskResult =
  | { status: "created"; task: AgentTask }
  | { status: "already_exists" };

export interface AgentTaskStore {
  createTask(task: AgentTask): Promise<CreateAgentTaskResult>;
  getTask(taskId: ID): Promise<AgentTask | undefined>;
}

export interface BoardBaseReader {
  getBoardBase(boardId: ID, boardSequence: number): Promise<BoardBase | undefined>;
}
