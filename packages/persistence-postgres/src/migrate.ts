import { createHash } from "node:crypto";
import type { SqlClient, SqlExecutor } from "./sql-client.js";

export class PostgresMigrationError extends Error {
  readonly version: number;
  readonly migrationName: string;

  constructor(message: string, version: number, migrationName: string) {
    super(message);
    this.name = "PostgresMigrationError";
    this.version = version;
    this.migrationName = migrationName;
  }
}

interface Migration {
  version: number;
  name: string;
  statements: readonly string[];
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "initial_board_persistence",
    statements: [
      `CREATE TABLE board_head (
         board_id TEXT PRIMARY KEY,
         current_sequence BIGINT NOT NULL
       )`,
      `CREATE TABLE board_snapshot (
         snapshot_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         board_sequence BIGINT NOT NULL,
         document JSONB NOT NULL,
         content_hash TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT board_snapshot_pkey PRIMARY KEY (snapshot_id),
         CONSTRAINT board_snapshot_board_sequence_key UNIQUE (board_id, board_sequence)
       )`,
      `CREATE TABLE board_transaction (
         transaction_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         board_sequence BIGINT NOT NULL,
         payload JSONB NOT NULL,
         CONSTRAINT board_transaction_pkey PRIMARY KEY (transaction_id),
         CONSTRAINT board_transaction_board_sequence_key UNIQUE (board_id, board_sequence)
       )`,
      `CREATE TABLE idempotency_record (
         tenant_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         operation TEXT NOT NULL,
         board_scope TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         board_id TEXT,
         request_hash TEXT NOT NULL,
         result JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT idempotency_record_pkey
           PRIMARY KEY (tenant_id, actor_id, operation, board_scope, idempotency_key),
         CONSTRAINT idempotency_record_board_scope_check
           CHECK (board_scope = COALESCE(board_id, ''))
       )`,
      `CREATE TABLE outbox_event (
         event_id TEXT NOT NULL,
         sequence BIGINT NOT NULL,
         event_type TEXT NOT NULL,
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         board_id TEXT,
         actor_id TEXT NOT NULL,
         correlation_id TEXT NOT NULL,
         causation_id TEXT NOT NULL,
         payload JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         published_at TIMESTAMPTZ,
         CONSTRAINT outbox_event_pkey PRIMARY KEY (event_id),
         CONSTRAINT outbox_event_sequence_key UNIQUE (sequence)
       )`,
      `CREATE INDEX outbox_event_pending_idx
         ON outbox_event (sequence)
         WHERE published_at IS NULL`,
      `CREATE INDEX board_snapshot_board_seq_idx
         ON board_snapshot (board_id, board_sequence DESC)`,
      `CREATE INDEX board_transaction_board_seq_idx
         ON board_transaction (board_id, board_sequence, transaction_id)`,
    ],
  },
  {
    version: 2,
    name: "candidate_persistence",
    statements: [
      `CREATE TABLE candidate_set (
         candidate_set_id TEXT PRIMARY KEY,
         task_id TEXT NOT NULL,
         creator_actor_id TEXT NOT NULL,
         base_snapshot_id TEXT NOT NULL,
         base_board_sequence BIGINT NOT NULL,
         visibility TEXT NOT NULL,
         completeness TEXT NOT NULL,
         preview_mode_hint TEXT NOT NULL,
         state TEXT NOT NULL,
         CONSTRAINT candidate_set_base_board_sequence_check
           CHECK (base_board_sequence >= 0),
         CONSTRAINT candidate_set_visibility_check
           CHECK (visibility IN ('private', 'shared')),
         CONSTRAINT candidate_set_completeness_check
           CHECK (completeness IN ('complete', 'partial')),
         CONSTRAINT candidate_set_preview_mode_hint_check
           CHECK (preview_mode_hint IN ('overlay', 'preview-branch')),
         CONSTRAINT candidate_set_state_check
           CHECK (state IN ('draft', 'ready', 'discarded', 'applied', 'expired'))
       )`,
      `CREATE TABLE candidate_revision (
         candidate_revision_id TEXT PRIMARY KEY,
         candidate_set_id TEXT NOT NULL,
         revision_number BIGINT NOT NULL,
         parent_revision_id TEXT,
         payload JSONB NOT NULL,
         CONSTRAINT candidate_revision_revision_number_check
           CHECK (revision_number >= 1),
         CONSTRAINT candidate_revision_set_fkey
           FOREIGN KEY (candidate_set_id)
           REFERENCES candidate_set (candidate_set_id),
         CONSTRAINT candidate_revision_set_number_key
           UNIQUE (candidate_set_id, revision_number),
         CONSTRAINT candidate_revision_set_id_key
           UNIQUE (candidate_set_id, candidate_revision_id),
         CONSTRAINT candidate_revision_parent_fkey
           FOREIGN KEY (candidate_set_id, parent_revision_id)
           REFERENCES candidate_revision (candidate_set_id, candidate_revision_id)
       )`,
      `CREATE INDEX candidate_set_task_idx
         ON candidate_set (task_id, candidate_set_id)`,
      `CREATE TABLE candidate_create_idempotency (
         creator_actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         candidate_set_id TEXT NOT NULL,
         CONSTRAINT candidate_create_idempotency_pkey
           PRIMARY KEY (creator_actor_id, idempotency_key),
         CONSTRAINT candidate_create_idempotency_set_fkey
           FOREIGN KEY (candidate_set_id)
           REFERENCES candidate_set (candidate_set_id)
       )`,
      `CREATE TABLE candidate_append_idempotency (
         actor_id TEXT NOT NULL,
         candidate_set_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         candidate_revision_id TEXT NOT NULL,
         CONSTRAINT candidate_append_idempotency_pkey
           PRIMARY KEY (actor_id, candidate_set_id, idempotency_key),
         CONSTRAINT candidate_append_idempotency_revision_fkey
           FOREIGN KEY (candidate_set_id, candidate_revision_id)
           REFERENCES candidate_revision (candidate_set_id, candidate_revision_id)
       )`,
    ],
  },
  {
    version: 3,
    name: "candidate_apply_idempotency",
    statements: [
      `CREATE TABLE candidate_apply_idempotency (
         actor_id TEXT NOT NULL,
         candidate_set_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         result JSONB NOT NULL,
         applied_transaction_id TEXT,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT candidate_apply_idempotency_pkey
           PRIMARY KEY (actor_id, candidate_set_id, idempotency_key),
         CONSTRAINT candidate_apply_idempotency_set_fkey
           FOREIGN KEY (candidate_set_id)
           REFERENCES candidate_set (candidate_set_id),
         CONSTRAINT candidate_apply_idempotency_transaction_fkey
           FOREIGN KEY (applied_transaction_id)
           REFERENCES board_transaction (transaction_id),
         CONSTRAINT candidate_apply_idempotency_result_check
           CHECK (
             COALESCE(
               CASE result->>'status'
                 WHEN 'applied' THEN
                   applied_transaction_id IS NOT NULL
                   AND applied_transaction_id = result->>'transactionId'
                 WHEN 'conflict' THEN
                   applied_transaction_id IS NULL
                 ELSE FALSE
               END,
               FALSE
             )
           )
       )`,
      `CREATE UNIQUE INDEX candidate_apply_idempotency_applied_set_idx
         ON candidate_apply_idempotency (candidate_set_id)
         WHERE applied_transaction_id IS NOT NULL`,
    ],
  },
  {
    version: 4,
    name: "persistence_owned_outbox_sequence",
    statements: [
      `CREATE TABLE outbox_sequence_state (
         singleton BOOLEAN PRIMARY KEY CHECK (singleton),
         last_sequence BIGINT NOT NULL CHECK (last_sequence >= 0)
       )`,
      `INSERT INTO outbox_sequence_state (singleton, last_sequence)
         SELECT TRUE, COALESCE(MAX(sequence), 0)
         FROM outbox_event`,
    ],
  },
  {
    version: 5,
    name: "durable_undo_lineage_projection",
    statements: [
      `CREATE TABLE undo_lineage (
         original_transaction_id TEXT PRIMARY KEY,
         state TEXT NOT NULL,
         undo_transaction_id TEXT,
         redo_transaction_id TEXT,
         CONSTRAINT undo_lineage_state_check
           CHECK (state IN ('active', 'undone', 'redone')),
         CONSTRAINT undo_lineage_undone_requires_undo_check
           CHECK (
             state <> 'undone'
             OR (undo_transaction_id IS NOT NULL AND redo_transaction_id IS NULL)
           ),
         CONSTRAINT undo_lineage_redone_requires_both_check
           CHECK (
             state <> 'redone'
             OR (undo_transaction_id IS NOT NULL AND redo_transaction_id IS NOT NULL)
           ),
         CONSTRAINT undo_lineage_active_has_no_compensation_check
           CHECK (
             state <> 'active'
             OR (undo_transaction_id IS NULL AND redo_transaction_id IS NULL)
           )
       )`,
      `CREATE TABLE undo_transaction_role (
         transaction_id TEXT PRIMARY KEY,
         original_transaction_id TEXT NOT NULL,
         role TEXT NOT NULL,
         CONSTRAINT undo_transaction_role_role_check
           CHECK (role IN ('original', 'undo', 'redo')),
         CONSTRAINT undo_transaction_role_original_fkey
           FOREIGN KEY (original_transaction_id)
           REFERENCES undo_lineage (original_transaction_id),
         CONSTRAINT undo_transaction_role_original_self_check
           CHECK (role <> 'original' OR transaction_id = original_transaction_id),
         CONSTRAINT undo_transaction_role_original_role_key
           UNIQUE (original_transaction_id, role)
       )`,
      `CREATE TABLE projection_checkpoint (
         projection_name TEXT PRIMARY KEY,
         last_projected_sequence BIGINT NOT NULL,
         CONSTRAINT projection_checkpoint_sequence_check
           CHECK (last_projected_sequence >= 0)
      )`,
    ],
  },
  {
    version: 6,
    name: "durable_agent_lifecycle",
    statements: [
      `CREATE TABLE agent_task (
         task_id TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         status TEXT NOT NULL,
         version BIGINT NOT NULL,
         current_attempt_number BIGINT NOT NULL,
         queued_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         payload JSONB NOT NULL,
         CONSTRAINT agent_task_identity_check
           CHECK (task_id <> '' AND tenant_id <> '' AND project_id <> '' AND board_id <> '' AND actor_id <> ''),
         CONSTRAINT agent_task_status_check
           CHECK (status IN (
             'created', 'planning', 'queued', 'running', 'ready',
             'ready_with_partial_candidates', 'failed', 'timed_out', 'cancelled'
           )),
         CONSTRAINT agent_task_version_check CHECK (version >= 1),
         CONSTRAINT agent_task_current_attempt_check CHECK (current_attempt_number >= 1),
         CONSTRAINT agent_task_payload_projection_check
           CHECK (
             jsonb_typeof(payload) = 'object'
             AND payload->>'id' IS NOT DISTINCT FROM task_id
             AND payload->>'projectId' IS NOT DISTINCT FROM project_id
             AND payload->>'boardId' IS NOT DISTINCT FROM board_id
             AND payload->>'actorId' IS NOT DISTINCT FROM actor_id
             AND payload->>'status' IS NOT DISTINCT FROM status
           ),
         CONSTRAINT agent_task_time_order_check
           CHECK (
             payload ? 'createdAt'
             AND (payload->>'createdAt')::timestamptz <= queued_at
             AND queued_at <= updated_at
           )
       )`,
      `CREATE TABLE agent_attempt (
         attempt_id TEXT PRIMARY KEY,
         task_id TEXT NOT NULL,
         attempt_number BIGINT NOT NULL,
         status TEXT NOT NULL,
         lease_version BIGINT NOT NULL,
         queued_at TIMESTAMPTZ NOT NULL,
         lease_token TEXT,
         lease_owner TEXT,
         lease_expires_at TIMESTAMPTZ,
         heartbeat_at TIMESTAMPTZ,
         completing_fence_token TEXT,
         completing_fence_version BIGINT,
         final_request_hash TEXT,
         terminal_outcome JSONB,
         payload JSONB NOT NULL,
         CONSTRAINT agent_attempt_task_fkey FOREIGN KEY (task_id) REFERENCES agent_task (task_id),
         CONSTRAINT agent_attempt_task_number_key UNIQUE (task_id, attempt_number),
         CONSTRAINT agent_attempt_lease_token_key UNIQUE (lease_token),
         CONSTRAINT agent_attempt_identity_check CHECK (attempt_id <> '' AND task_id <> ''),
         CONSTRAINT agent_attempt_number_check CHECK (attempt_number >= 1),
         CONSTRAINT agent_attempt_lease_version_check CHECK (lease_version >= 0),
         CONSTRAINT agent_attempt_status_check
           CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'timed_out', 'cancelled')),
         CONSTRAINT agent_attempt_payload_projection_check
           CHECK (
             jsonb_typeof(payload) = 'object'
             AND payload->>'id' IS NOT DISTINCT FROM attempt_id
             AND payload->>'taskId' IS NOT DISTINCT FROM task_id
             AND payload ? 'attemptNumber'
             AND (payload->>'attemptNumber')::bigint = attempt_number
             AND payload->>'status' IS NOT DISTINCT FROM status
           ),
         CONSTRAINT agent_attempt_live_lease_check
           CHECK (
             (status = 'running'
               AND lease_token IS NOT NULL AND lease_owner IS NOT NULL
               AND lease_expires_at IS NOT NULL AND heartbeat_at IS NOT NULL)
             OR
             (status <> 'running'
               AND lease_token IS NULL AND lease_owner IS NULL
               AND lease_expires_at IS NULL AND heartbeat_at IS NULL)
           ),
         CONSTRAINT agent_attempt_live_lease_version_check CHECK (status <> 'running' OR lease_version >= 1),
         CONSTRAINT agent_attempt_live_lease_time_check
           CHECK (
             status <> 'running'
             OR ((payload->>'startedAt')::timestamptz <= heartbeat_at AND heartbeat_at < lease_expires_at)
           ),
         CONSTRAINT agent_attempt_fence_check
           CHECK (
             (completing_fence_token IS NULL AND completing_fence_version IS NULL)
             OR (completing_fence_token IS NOT NULL AND completing_fence_version = lease_version)
           ),
         CONSTRAINT agent_attempt_terminal_outcome_check
           CHECK (
             terminal_outcome IS NULL
             OR (jsonb_typeof(terminal_outcome) = 'object'
               AND terminal_outcome ? 'kind'
               AND terminal_outcome ? 'reason'
               AND terminal_outcome->>'kind' IN ('failed', 'timed_out', 'cancelled')
               AND terminal_outcome->>'reason' <> '')
           ),
         CONSTRAINT agent_attempt_status_shape_check
           CHECK (
             CASE status
               WHEN 'queued' THEN
                 lease_version = 0
                 AND NOT (payload ? 'startedAt') AND NOT (payload ? 'finishedAt')
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NULL
               WHEN 'running' THEN
                 payload ? 'startedAt' AND NOT (payload ? 'finishedAt')
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NULL
               WHEN 'succeeded' THEN
                 payload ? 'startedAt' AND payload ? 'finishedAt'
                 AND payload ? 'outputManifestHash'
                 AND completing_fence_token IS NOT NULL AND final_request_hash IS NOT NULL
                 AND terminal_outcome IS NULL
               WHEN 'failed' THEN
                 payload ? 'startedAt' AND payload ? 'finishedAt'
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NOT NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NOT NULL
                 AND terminal_outcome->>'kind' = 'failed'
               WHEN 'timed_out' THEN
                 payload ? 'startedAt' AND payload ? 'finishedAt'
                 AND NOT (payload ? 'outputManifestHash')
                 AND completing_fence_token IS NOT NULL AND final_request_hash IS NULL
                 AND terminal_outcome IS NOT NULL
                 AND terminal_outcome->>'kind' = 'timed_out'
               WHEN 'cancelled' THEN
                 payload ? 'finishedAt' AND NOT (payload ? 'outputManifestHash')
                 AND final_request_hash IS NULL AND terminal_outcome IS NOT NULL
                 AND terminal_outcome->>'kind' = 'cancelled'
                 AND ((payload ? 'startedAt') = (completing_fence_token IS NOT NULL))
               ELSE FALSE
             END
           )
       )`,
      `ALTER TABLE agent_task
         ADD CONSTRAINT agent_task_current_attempt_fkey
         FOREIGN KEY (task_id, current_attempt_number)
         REFERENCES agent_attempt (task_id, attempt_number)
         DEFERRABLE INITIALLY DEFERRED`,
      `CREATE INDEX agent_task_authorized_read_idx
         ON agent_task (tenant_id, project_id, board_id, task_id)`,
      `CREATE INDEX agent_task_live_queue_idx
         ON agent_task (status, queued_at, task_id)
         WHERE status IN ('queued', 'running')`,
      `CREATE INDEX agent_attempt_claim_idx
         ON agent_attempt (status, queued_at, task_id, attempt_number)
         WHERE status IN ('queued', 'running')`,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM candidate_set candidate
           LEFT JOIN agent_task task ON task.task_id = candidate.task_id
           WHERE task.task_id IS NULL
         ) THEN
           RAISE EXCEPTION 'candidate_set contains orphan task_id values'
             USING ERRCODE = '23503', CONSTRAINT = 'candidate_set_task_fkey';
         END IF;
       END
       $$`,
      `ALTER TABLE candidate_set
         ADD CONSTRAINT candidate_set_task_fkey
         FOREIGN KEY (task_id) REFERENCES agent_task (task_id)`,
    ],
  },
  {
    version: 7,
    name: "prototype_artifact_persistence",
    statements: [
      `CREATE TABLE prototype_artifact (
         artifact_id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         kind TEXT NOT NULL,
         current_revision_id TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         deleted_at TIMESTAMPTZ,
         CONSTRAINT prototype_artifact_kind_check CHECK (kind IN ('ui', 'diagram', 'blank'))
       )`,
      `CREATE TABLE prototype_artifact_revision (
         revision_id TEXT PRIMARY KEY,
         artifact_id TEXT NOT NULL REFERENCES prototype_artifact (artifact_id),
         project_id TEXT NOT NULL,
         revision_number INTEGER NOT NULL CHECK (revision_number > 0),
         parent_revision_id TEXT REFERENCES prototype_artifact_revision (revision_id),
         status TEXT NOT NULL,
         document JSONB NOT NULL,
         content_hash TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT prototype_artifact_revision_status_check CHECK (status IN ('draft', 'kept')),
         CONSTRAINT prototype_artifact_revision_number_key UNIQUE (artifact_id, revision_number)
       )`,
      `CREATE INDEX prototype_artifact_project_idx
         ON prototype_artifact (project_id, created_at, artifact_id)
         WHERE deleted_at IS NULL`,
      `CREATE INDEX prototype_artifact_revision_artifact_idx
         ON prototype_artifact_revision (artifact_id, revision_number DESC)`,
    ],
  },
  {
    version: 8,
    name: "a26_changeset_uow_and_blob_store",
    statements: [
      `CREATE TABLE solution_branch_head (
         head_id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         branch_id TEXT NOT NULL,
         sequence BIGINT NOT NULL CHECK (sequence >= 1),
         parent_head_id TEXT,
         spec_revision_id TEXT NOT NULL,
         code_revision_id TEXT NOT NULL,
         design_system_revision_id TEXT NOT NULL,
         requirement_set_revision_id TEXT NOT NULL,
         spec_revision_kind TEXT GENERATED ALWAYS AS ('prototype') STORED,
         code_revision_kind TEXT GENERATED ALWAYS AS ('code_project') STORED,
         design_system_revision_kind TEXT GENERATED ALWAYS AS ('design_system') STORED,
         requirement_set_revision_kind TEXT GENERATED ALWAYS AS ('requirement_set') STORED,
         advanced_by TEXT NOT NULL,
         advanced_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT solution_branch_head_sequence_key UNIQUE (project_id, branch_id, sequence),
         CONSTRAINT solution_branch_head_scope_id_key UNIQUE (project_id, branch_id, head_id),
         CONSTRAINT solution_branch_head_parent_fkey
           FOREIGN KEY (project_id, branch_id, parent_head_id)
           REFERENCES solution_branch_head (project_id, branch_id, head_id),
         CONSTRAINT solution_branch_head_parent_shape_check CHECK (
           (sequence = 1 AND parent_head_id IS NULL) OR
           (sequence > 1 AND parent_head_id IS NOT NULL)
         )
       )`,
      `CREATE TABLE draft_change_set (
         draft_change_set_id TEXT PRIMARY KEY,
         project_id TEXT NOT NULL,
         branch_id TEXT NOT NULL,
         base_head_id TEXT NOT NULL,
         intent_revision_id TEXT NOT NULL,
         status TEXT NOT NULL,
         latest_revision_id TEXT,
         next_revision_number BIGINT NOT NULL CHECK (next_revision_number >= 1),
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT draft_change_set_base_head_fkey
           FOREIGN KEY (project_id, branch_id, base_head_id)
           REFERENCES solution_branch_head (project_id, branch_id, head_id),
         CONSTRAINT draft_change_set_status_check
           CHECK (status IN ('draft', 'evaluating', 'ready_for_review', 'blocked', 'applied', 'rejected', 'expired')),
         CONSTRAINT draft_change_set_project_id_key UNIQUE (project_id, draft_change_set_id)
       )`,
      `CREATE TABLE draft_candidate_revision (
         candidate_revision_id TEXT NOT NULL,
         draft_change_set_id TEXT NOT NULL REFERENCES draft_change_set (draft_change_set_id),
         revision_number BIGINT NOT NULL CHECK (revision_number >= 1),
         parent_revision_id TEXT,
         delta JSONB NOT NULL,
         payload_hash TEXT NOT NULL,
         policy_hash TEXT NOT NULL,
         evidence_digest TEXT NOT NULL,
         sealed_digest TEXT,
         sealed_at TIMESTAMPTZ,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (candidate_revision_id),
         CONSTRAINT draft_candidate_revision_scope_id_key
           UNIQUE (draft_change_set_id, candidate_revision_id),
         CONSTRAINT draft_candidate_revision_number_key
           UNIQUE (draft_change_set_id, revision_number),
         CONSTRAINT draft_candidate_revision_parent_fkey
           FOREIGN KEY (draft_change_set_id, parent_revision_id)
           REFERENCES draft_candidate_revision (draft_change_set_id, candidate_revision_id),
         CONSTRAINT draft_candidate_revision_seal_check CHECK (
           (sealed_digest IS NULL AND sealed_at IS NULL) OR
           (sealed_digest IS NOT NULL AND sealed_at IS NOT NULL)
         )
       )`,
      `ALTER TABLE draft_change_set
         ADD CONSTRAINT draft_change_set_latest_revision_fkey
         FOREIGN KEY (draft_change_set_id, latest_revision_id)
         REFERENCES draft_candidate_revision (draft_change_set_id, candidate_revision_id)`,
      `CREATE TABLE a26_artifact_revision (
         project_id TEXT NOT NULL,
         revision_id TEXT NOT NULL,
         artifact_id TEXT NOT NULL,
         kind TEXT NOT NULL,
         parent_revision_id TEXT,
         content_hash TEXT NOT NULL,
         payload JSONB NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, revision_id),
         CONSTRAINT a26_artifact_revision_project_id_kind_key UNIQUE (project_id, revision_id, kind),
         CONSTRAINT a26_artifact_revision_lineage_key UNIQUE (project_id, revision_id, artifact_id, kind),
         CONSTRAINT a26_artifact_revision_parent_fkey
           FOREIGN KEY (project_id, parent_revision_id, artifact_id, kind)
           REFERENCES a26_artifact_revision (project_id, revision_id, artifact_id, kind),
         CONSTRAINT a26_artifact_revision_kind_check
           CHECK (kind IN ('prototype', 'code_project', 'design_system', 'requirement_set'))
       )`,
      `CREATE TABLE a26_placement_transaction (
         project_id TEXT NOT NULL,
         transaction_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         operations_hash TEXT NOT NULL,
         payload JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, transaction_id)
       )`,
      `CREATE TABLE a26_change_set_approval (
         project_id TEXT NOT NULL,
         approval_id TEXT NOT NULL,
         candidate_revision_id TEXT NOT NULL,
         sealed_digest TEXT NOT NULL,
         policy_hash TEXT NOT NULL,
         reviewer_actor_id TEXT NOT NULL,
         reviewer_role TEXT NOT NULL CHECK (reviewer_role IN ('owner', 'reviewer', 'admin')),
         approval_scope TEXT NOT NULL CHECK (approval_scope IN ('candidate', 'project')),
         conditions_hash TEXT NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('approved', 'rejected', 'revoked')),
         expires_at TIMESTAMPTZ NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, approval_id)
       )`,
      `CREATE TABLE a26_evidence_receipt (
         project_id TEXT NOT NULL,
         receipt_id TEXT NOT NULL,
         candidate_revision_id TEXT NOT NULL,
         sealed_digest TEXT NOT NULL,
         policy_hash TEXT NOT NULL,
         evidence_digest TEXT NOT NULL,
         domain TEXT NOT NULL CHECK (domain IN ('build', 'test', 'runtime', 'responsive', 'accessibility', 'security', 'visual', 'acceptance')),
         status TEXT NOT NULL CHECK (status IN ('passed', 'failed')),
         evidence_blob_hash TEXT NOT NULL,
         evidence_blob_scope JSONB NOT NULL,
         issued_by TEXT NOT NULL,
         issued_at TIMESTAMPTZ NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, receipt_id)
       )`,
      `CREATE TABLE a26_evidence_gate_policy (
         project_id TEXT NOT NULL,
         policy_hash TEXT NOT NULL,
         required_hard_domains JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, policy_hash),
         CONSTRAINT a26_evidence_gate_policy_domains_array CHECK (jsonb_typeof(required_hard_domains) = 'array')
       )`,
      `CREATE TABLE a26_change_set_approval_ref (
         project_id TEXT NOT NULL,
         draft_change_set_id TEXT NOT NULL,
         approval_ref TEXT NOT NULL,
         PRIMARY KEY (project_id, draft_change_set_id, approval_ref),
         FOREIGN KEY (project_id, draft_change_set_id)
           REFERENCES draft_change_set (project_id, draft_change_set_id),
         FOREIGN KEY (project_id, approval_ref)
           REFERENCES a26_change_set_approval (project_id, approval_id)
       )`,
      `CREATE TABLE a26_change_set_evidence_ref (
         project_id TEXT NOT NULL,
         draft_change_set_id TEXT NOT NULL,
         evidence_receipt_id TEXT NOT NULL,
         PRIMARY KEY (project_id, draft_change_set_id, evidence_receipt_id),
         FOREIGN KEY (project_id, draft_change_set_id)
           REFERENCES draft_change_set (project_id, draft_change_set_id),
         FOREIGN KEY (project_id, evidence_receipt_id)
           REFERENCES a26_evidence_receipt (project_id, receipt_id)
       )`,
      `CREATE TABLE content_blob (
         project_id TEXT NOT NULL,
         content_hash TEXT NOT NULL,
         blob_class TEXT NOT NULL,
         media_type TEXT NOT NULL,
         size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
         bytes BYTEA NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, content_hash, blob_class),
         CONSTRAINT content_blob_class_check CHECK (blob_class IN ('source', 'derived', 'evidence')),
         CONSTRAINT content_blob_size_check CHECK (octet_length(bytes) = size_bytes)
       )`,
      `CREATE TABLE content_blob_descriptor (
         project_id TEXT NOT NULL,
         content_hash TEXT NOT NULL,
         blob_class TEXT NOT NULL,
         scope_key TEXT NOT NULL,
         scope JSONB NOT NULL,
         retention JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, content_hash, blob_class, scope_key),
         FOREIGN KEY (project_id, content_hash, blob_class)
           REFERENCES content_blob (project_id, content_hash, blob_class) ON DELETE CASCADE
       )`,
      `CREATE TABLE change_set_apply_idempotency (
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         result JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, idempotency_key)
       )`,
      `ALTER TABLE solution_branch_head
         ADD CONSTRAINT solution_branch_head_spec_revision_fkey
           FOREIGN KEY (project_id, spec_revision_id, spec_revision_kind)
           REFERENCES a26_artifact_revision (project_id, revision_id, kind),
         ADD CONSTRAINT solution_branch_head_code_revision_fkey
           FOREIGN KEY (project_id, code_revision_id, code_revision_kind)
           REFERENCES a26_artifact_revision (project_id, revision_id, kind),
         ADD CONSTRAINT solution_branch_head_design_revision_fkey
           FOREIGN KEY (project_id, design_system_revision_id, design_system_revision_kind)
           REFERENCES a26_artifact_revision (project_id, revision_id, kind),
         ADD CONSTRAINT solution_branch_head_requirement_revision_fkey
           FOREIGN KEY (project_id, requirement_set_revision_id, requirement_set_revision_kind)
           REFERENCES a26_artifact_revision (project_id, revision_id, kind)`,
      `CREATE FUNCTION enforce_solution_branch_head_predecessor()
         RETURNS trigger LANGUAGE plpgsql AS $$
         DECLARE parent_sequence BIGINT;
         BEGIN
           IF NEW.sequence = 1 THEN RETURN NEW; END IF;
           SELECT sequence INTO parent_sequence
             FROM solution_branch_head
            WHERE project_id = NEW.project_id
              AND branch_id = NEW.branch_id
              AND head_id = NEW.parent_head_id;
           IF parent_sequence IS NULL OR parent_sequence <> NEW.sequence - 1 THEN
             RAISE EXCEPTION 'solution branch head parent must be the exact predecessor'
               USING ERRCODE = '23514';
           END IF;
           RETURN NEW;
         END $$`,
      `CREATE TRIGGER solution_branch_head_predecessor_trigger
         BEFORE INSERT ON solution_branch_head
         FOR EACH ROW EXECUTE FUNCTION enforce_solution_branch_head_predecessor()`,
      `CREATE INDEX solution_branch_head_latest_idx
         ON solution_branch_head (project_id, branch_id, sequence DESC)`,
      `CREATE INDEX draft_change_set_project_branch_idx
         ON draft_change_set (project_id, branch_id, updated_at DESC)`,
      `CREATE INDEX content_blob_descriptor_retention_idx
         ON content_blob_descriptor ((retention->>'kind'))`,
    ],
  },
  {
    version: 9,
    name: "workflow_graph_revisions",
    statements: [
      `CREATE TABLE workflow_graph (
         project_id TEXT NOT NULL,
         graph_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         current_version BIGINT NOT NULL CHECK (current_version >= 1),
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, graph_id),
         CONSTRAINT workflow_graph_identity_check
           CHECK (project_id <> '' AND graph_id <> '' AND board_id <> '' AND created_by <> ''),
         CONSTRAINT workflow_graph_time_order_check CHECK (created_at <= updated_at),
         CONSTRAINT workflow_graph_current_version_key
           UNIQUE (project_id, graph_id, current_version)
       )`,
      `CREATE TABLE workflow_graph_revision (
         project_id TEXT NOT NULL,
         graph_id TEXT NOT NULL,
         version BIGINT NOT NULL CHECK (version >= 1),
         document JSONB NOT NULL,
         content_hash TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, graph_id, version),
         CONSTRAINT workflow_graph_revision_graph_fkey
           FOREIGN KEY (project_id, graph_id)
           REFERENCES workflow_graph (project_id, graph_id),
         CONSTRAINT workflow_graph_revision_projection_check CHECK (
           jsonb_typeof(document) = 'object'
           AND document->>'projectId' IS NOT DISTINCT FROM project_id
           AND document->>'graphId' IS NOT DISTINCT FROM graph_id
           AND document ? 'version'
           AND (document->>'version')::bigint = version
           AND document->>'updatedBy' IS NOT DISTINCT FROM created_by
           AND (document->>'updatedAt')::timestamptz = created_at
         )
       )`,
      `ALTER TABLE workflow_graph
         ADD CONSTRAINT workflow_graph_current_revision_fkey
         FOREIGN KEY (project_id, graph_id, current_version)
         REFERENCES workflow_graph_revision (project_id, graph_id, version)
         DEFERRABLE INITIALLY DEFERRED`,
      `CREATE TABLE workflow_graph_save_idempotency (
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         graph_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         version BIGINT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, graph_id, idempotency_key),
         CONSTRAINT workflow_graph_save_revision_fkey
           FOREIGN KEY (project_id, graph_id, version)
           REFERENCES workflow_graph_revision (project_id, graph_id, version)
       )`,
      `CREATE INDEX workflow_graph_board_idx
         ON workflow_graph (project_id, board_id, updated_at, graph_id)`,
    ],
  },
  {
    version: 10,
    name: "workflow_run_event_log",
    statements: [
      `CREATE TABLE workflow_run (
         project_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         graph_id TEXT NOT NULL,
         graph_version BIGINT NOT NULL CHECK (graph_version >= 1),
         document JSONB NOT NULL,
         snapshot JSONB NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
         high_water_sequence BIGINT NOT NULL CHECK (high_water_sequence >= 0),
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         started_at TIMESTAMPTZ,
         cancel_requested_at TIMESTAMPTZ,
         finished_at TIMESTAMPTZ,
         PRIMARY KEY (project_id, run_id),
         CONSTRAINT workflow_run_graph_revision_fkey
           FOREIGN KEY (project_id, graph_id, graph_version)
           REFERENCES workflow_graph_revision (project_id, graph_id, version),
         CONSTRAINT workflow_run_identity_check
           CHECK (project_id <> '' AND run_id <> '' AND graph_id <> '' AND created_by <> ''),
         CONSTRAINT workflow_run_projection_check CHECK (
           jsonb_typeof(document) = 'object'
           AND jsonb_typeof(snapshot) = 'object'
           AND document->>'projectId' IS NOT DISTINCT FROM project_id
           AND document->>'runId' IS NOT DISTINCT FROM run_id
           AND document->>'graphId' IS NOT DISTINCT FROM graph_id
           AND document ? 'graphVersion'
           AND (document->>'graphVersion')::bigint = graph_version
           AND document->>'createdBy' IS NOT DISTINCT FROM created_by
           AND (document->>'createdAt')::timestamptz = created_at
           AND snapshot->'run' = document
           AND snapshot->>'status' IS NOT DISTINCT FROM status
           AND snapshot ? 'highWaterSequence'
           AND (snapshot->>'highWaterSequence')::bigint = high_water_sequence
         ),
         CONSTRAINT workflow_run_time_order_check CHECK (
           (started_at IS NULL OR created_at <= started_at)
           AND (cancel_requested_at IS NULL OR created_at <= cancel_requested_at)
           AND (finished_at IS NULL OR created_at <= finished_at)
           AND (started_at IS NULL OR finished_at IS NULL OR started_at <= finished_at)
         )
       )`,
      `CREATE TABLE workflow_run_event (
         project_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         sequence BIGINT NOT NULL CHECK (sequence >= 1),
         event_id TEXT NOT NULL,
         event JSONB NOT NULL,
         event_hash TEXT NOT NULL,
         observed_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, run_id, sequence),
         CONSTRAINT workflow_run_event_id_key UNIQUE (project_id, run_id, event_id),
         CONSTRAINT workflow_run_event_run_fkey
           FOREIGN KEY (project_id, run_id)
           REFERENCES workflow_run (project_id, run_id),
         CONSTRAINT workflow_run_event_projection_check CHECK (
           jsonb_typeof(event) = 'object'
           AND event->>'runId' IS NOT DISTINCT FROM run_id
           AND event->>'eventId' IS NOT DISTINCT FROM event_id
           AND event ? 'sequence'
           AND (event->>'sequence')::bigint = sequence
           AND event->>'eventHash' IS NOT DISTINCT FROM event_hash
           AND (event->>'observedAt')::timestamptz = observed_at
         )
       )`,
      `CREATE TABLE workflow_run_start_idempotency (
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         run_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, idempotency_key),
         CONSTRAINT workflow_run_start_identity_check
           CHECK (project_id <> '' AND actor_id <> '' AND idempotency_key <> '' AND run_id <> ''),
         CONSTRAINT workflow_run_start_run_fkey
           FOREIGN KEY (project_id, run_id)
           REFERENCES workflow_run (project_id, run_id)
       )`,
      `CREATE INDEX workflow_run_graph_idx
         ON workflow_run (project_id, graph_id, graph_version, created_at, run_id)`,
    ],
  },
  {
    version: 11,
    name: "workflow_run_execution_lease",
    statements: [
      `CREATE TABLE workflow_run_execution_lease (
         project_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         lease_version BIGINT NOT NULL CHECK (lease_version >= 1),
         lease_token TEXT NOT NULL,
         owner TEXT NOT NULL,
         heartbeat_at TIMESTAMPTZ NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL,
         released_at TIMESTAMPTZ,
         PRIMARY KEY (project_id, run_id),
         CONSTRAINT workflow_run_execution_lease_run_fkey
           FOREIGN KEY (project_id, run_id)
           REFERENCES workflow_run (project_id, run_id),
         CONSTRAINT workflow_run_execution_lease_identity_check
           CHECK (project_id <> '' AND run_id <> '' AND lease_token <> '' AND owner <> ''),
         CONSTRAINT workflow_run_execution_lease_time_check
           CHECK (
             heartbeat_at < expires_at
             AND (released_at IS NULL OR heartbeat_at <= released_at)
           )
       )`,
      `CREATE INDEX workflow_run_execution_lease_expiry_idx
         ON workflow_run_execution_lease (released_at, expires_at, project_id, run_id)`,
    ],
  },
  {
    version: 12,
    name: "agent_orchestration_observations",
    statements: [
      `CREATE TABLE agent_orchestration_run (
         project_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         board_id TEXT NOT NULL,
         task_id TEXT NOT NULL REFERENCES agent_task (task_id),
         authorized_phases JSONB NOT NULL,
         document JSONB NOT NULL,
         plan_hash TEXT NOT NULL,
         current_observation_version BIGINT NOT NULL CHECK (current_observation_version >= 1),
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, run_id),
         CONSTRAINT agent_orchestration_run_identity_check
           CHECK (project_id <> '' AND run_id <> '' AND board_id <> '' AND task_id <> '' AND created_by <> ''),
         CONSTRAINT agent_orchestration_run_document_check CHECK (
           jsonb_typeof(authorized_phases) = 'array'
           AND jsonb_array_length(authorized_phases) > 0
           AND jsonb_typeof(document) = 'object'
           AND document->>'runId' IS NOT DISTINCT FROM run_id
           AND (document->>'createdAt')::timestamptz = created_at
         ),
         CONSTRAINT agent_orchestration_run_time_check CHECK (created_at <= updated_at),
         CONSTRAINT agent_orchestration_run_current_observation_key
           UNIQUE (project_id, run_id, current_observation_version)
       )`,
      `CREATE TABLE agent_orchestration_observation_revision (
         project_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         version BIGINT NOT NULL CHECK (version >= 1),
         document JSONB NOT NULL,
         content_hash TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, run_id, version),
         CONSTRAINT agent_orchestration_observation_run_fkey
           FOREIGN KEY (project_id, run_id)
           REFERENCES agent_orchestration_run (project_id, run_id),
         CONSTRAINT agent_orchestration_observation_document_check CHECK (
           jsonb_typeof(document) = 'object'
           AND document->>'runId' IS NOT DISTINCT FROM run_id
           AND (document->>'updatedAt')::timestamptz = created_at
         )
       )`,
      `ALTER TABLE agent_orchestration_run
         ADD CONSTRAINT agent_orchestration_run_current_observation_fkey
         FOREIGN KEY (project_id, run_id, current_observation_version)
         REFERENCES agent_orchestration_observation_revision (project_id, run_id, version)
         DEFERRABLE INITIALLY DEFERRED`,
      `CREATE TABLE agent_orchestration_save_idempotency (
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         observation_version BIGINT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, run_id, idempotency_key),
         CONSTRAINT agent_orchestration_save_observation_fkey
           FOREIGN KEY (project_id, run_id, observation_version)
           REFERENCES agent_orchestration_observation_revision (project_id, run_id, version)
       )`,
      `CREATE INDEX agent_orchestration_task_idx
         ON agent_orchestration_run (project_id, board_id, task_id, created_at, run_id)`,
    ],
  },
  {
    version: 13,
    name: "project_context_revisions",
    statements: [
      `CREATE TABLE project_context_head (
         project_id TEXT PRIMARY KEY,
         current_revision_id TEXT NOT NULL,
         current_revision_number BIGINT NOT NULL CHECK (current_revision_number >= 1),
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT project_context_head_identity_check
           CHECK (project_id <> '' AND current_revision_id <> '' AND created_by <> ''),
         CONSTRAINT project_context_head_time_check CHECK (created_at <= updated_at),
         CONSTRAINT project_context_head_revision_key
           UNIQUE (project_id, current_revision_id, current_revision_number)
       )`,
      `CREATE TABLE project_context_revision (
         project_id TEXT NOT NULL,
         revision_id TEXT NOT NULL,
         revision_number BIGINT NOT NULL CHECK (revision_number >= 1),
         parent_revision_id TEXT,
         document JSONB NOT NULL,
         content_hash TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, revision_id),
         UNIQUE (project_id, revision_number),
         UNIQUE (project_id, revision_id, revision_number),
         CONSTRAINT project_context_revision_parent_fkey
           FOREIGN KEY (project_id, parent_revision_id)
           REFERENCES project_context_revision (project_id, revision_id),
         CONSTRAINT project_context_revision_document_check CHECK (
           jsonb_typeof(document) = 'object'
           AND document->>'id' IS NOT DISTINCT FROM revision_id
           AND document->>'projectId' IS NOT DISTINCT FROM project_id
           AND (document->>'revisionNumber')::bigint = revision_number
           AND document->>'parentRevisionId' IS NOT DISTINCT FROM parent_revision_id
           AND document->>'createdBy' IS NOT DISTINCT FROM created_by
           AND (document->>'createdAt')::timestamptz = created_at
         )
       )`,
      `ALTER TABLE project_context_head
         ADD CONSTRAINT project_context_head_current_revision_fkey
         FOREIGN KEY (project_id, current_revision_id, current_revision_number)
         REFERENCES project_context_revision (project_id, revision_id, revision_number)
         DEFERRABLE INITIALLY DEFERRED`,
      `CREATE TABLE project_context_save_idempotency (
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         revision_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, idempotency_key),
         CONSTRAINT project_context_save_revision_fkey
           FOREIGN KEY (project_id, revision_id)
           REFERENCES project_context_revision (project_id, revision_id)
      )`,
    ],
  },
  {
    version: 14,
    name: "workflow_branch_decisions",
    statements: [
      `ALTER TABLE prototype_artifact_revision
         ADD COLUMN variant_lineage JSONB,
         ADD CONSTRAINT prototype_artifact_revision_variant_check CHECK (
           variant_lineage IS NULL OR jsonb_typeof(variant_lineage) = 'object'
         )`,
      `CREATE UNIQUE INDEX prototype_artifact_variant_branch_key
         ON prototype_artifact_revision (project_id, ((variant_lineage)->>'branchId'))
         WHERE variant_lineage IS NOT NULL AND revision_number = 1`,
      `CREATE UNIQUE INDEX workflow_run_branch_id_key
         ON workflow_run (project_id, ((document->'branch')->>'branchId'))
         WHERE document ? 'branch'`,
      `CREATE TABLE workflow_branch_decision (
         project_id TEXT NOT NULL,
         branch_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         decision_id TEXT NOT NULL,
         decision TEXT NOT NULL CHECK (decision IN ('promoted', 'discarded')),
         decided_by TEXT NOT NULL,
         decided_at TIMESTAMPTZ NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         PRIMARY KEY (project_id, branch_id),
         UNIQUE (project_id, decision_id),
         UNIQUE (project_id, decided_by, idempotency_key),
         CONSTRAINT workflow_branch_decision_run_fkey
           FOREIGN KEY (project_id, run_id)
           REFERENCES workflow_run (project_id, run_id),
         CONSTRAINT workflow_branch_decision_identity_check
           CHECK (project_id <> '' AND branch_id <> '' AND run_id <> '' AND decision_id <> '' AND decided_by <> '')
       )`,
    ],
  },
  {
    version: 15,
    name: "workflow_branch_lookup",
    statements: [
      `CREATE INDEX workflow_run_branch_base_idx
         ON workflow_run (project_id, ((document->'branch')->>'baseRunId'), created_at, run_id)
         WHERE document ? 'branch'`,
    ],
  },
  {
    version: 16,
    name: "research_source_revisions",
    statements: [
      `CREATE TABLE research_source (
         project_id TEXT NOT NULL,
         source_id TEXT NOT NULL,
         kind TEXT NOT NULL CHECK (kind IN ('note')),
         title TEXT NOT NULL,
         current_revision_id TEXT NOT NULL,
         current_revision_number BIGINT NOT NULL CHECK (current_revision_number >= 1),
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, source_id),
         UNIQUE (project_id, source_id, current_revision_id, current_revision_number),
         CONSTRAINT research_source_identity_check
           CHECK (project_id <> '' AND source_id <> '' AND title <> '' AND created_by <> ''),
         CONSTRAINT research_source_time_check CHECK (created_at <= updated_at)
       )`,
      `CREATE TABLE research_source_revision (
         project_id TEXT NOT NULL,
         source_id TEXT NOT NULL,
         revision_id TEXT NOT NULL,
         revision_number BIGINT NOT NULL CHECK (revision_number >= 1),
         parent_revision_id TEXT,
         kind TEXT NOT NULL CHECK (kind IN ('note')),
         title TEXT NOT NULL,
         content_hash TEXT NOT NULL,
         blob_class TEXT NOT NULL DEFAULT 'source' CHECK (blob_class = 'source'),
         media_type TEXT NOT NULL CHECK (media_type = 'text/plain;charset=utf-8'),
         size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
         search_excerpt TEXT NOT NULL,
         search_vector TSVECTOR NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, revision_id),
         UNIQUE (project_id, source_id, revision_number),
         UNIQUE (project_id, source_id, revision_id, revision_number),
         CONSTRAINT research_source_revision_source_fkey
           FOREIGN KEY (project_id, source_id)
           REFERENCES research_source (project_id, source_id)
           DEFERRABLE INITIALLY DEFERRED,
         CONSTRAINT research_source_revision_parent_fkey
           FOREIGN KEY (project_id, parent_revision_id)
           REFERENCES research_source_revision (project_id, revision_id),
         CONSTRAINT research_source_revision_blob_fkey
           FOREIGN KEY (project_id, content_hash, blob_class)
           REFERENCES content_blob (project_id, content_hash, blob_class),
         CONSTRAINT research_source_revision_identity_check
           CHECK (project_id <> '' AND source_id <> '' AND revision_id <> '' AND title <> '' AND created_by <> '')
       )`,
      `ALTER TABLE research_source
         ADD CONSTRAINT research_source_current_revision_fkey
         FOREIGN KEY (project_id, source_id, current_revision_id, current_revision_number)
         REFERENCES research_source_revision (project_id, source_id, revision_id, revision_number)
         DEFERRABLE INITIALLY DEFERRED`,
      `CREATE TABLE research_source_ingest_idempotency (
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         source_id TEXT NOT NULL,
         revision_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, idempotency_key),
         CONSTRAINT research_source_ingest_source_fkey
           FOREIGN KEY (project_id, source_id)
           REFERENCES research_source (project_id, source_id),
         CONSTRAINT research_source_ingest_revision_fkey
           FOREIGN KEY (project_id, revision_id)
           REFERENCES research_source_revision (project_id, revision_id)
       )`,
      `CREATE INDEX research_source_updated_idx
         ON research_source (project_id, updated_at DESC, source_id)`,
      `CREATE INDEX research_source_revision_search_idx
         ON research_source_revision USING GIN (search_vector)`,
    ],
  },
  {
    version: 17,
    name: "research_source_utf8_files",
    statements: [
      `ALTER TABLE research_source
         DROP CONSTRAINT research_source_kind_check,
         ADD CONSTRAINT research_source_kind_check CHECK (kind IN ('note', 'file'))`,
      `ALTER TABLE research_source_revision
         ADD COLUMN file_name TEXT,
         DROP CONSTRAINT research_source_revision_kind_check,
         DROP CONSTRAINT research_source_revision_media_type_check,
         ADD CONSTRAINT research_source_revision_kind_check CHECK (kind IN ('note', 'file')),
         ADD CONSTRAINT research_source_revision_content_check CHECK (
           (kind = 'note' AND file_name IS NULL AND media_type = 'text/plain;charset=utf-8')
           OR
           (kind = 'file' AND file_name IS NOT NULL AND file_name <> ''
             AND media_type IN ('text/plain', 'text/markdown', 'text/csv', 'application/json'))
      )`,
    ],
  },
  {
    version: 18,
    name: "research_source_web_pages",
    statements: [
      `ALTER TABLE research_source
         DROP CONSTRAINT research_source_kind_check,
         ADD CONSTRAINT research_source_kind_check CHECK (kind IN ('note', 'file', 'web_page'))`,
      `ALTER TABLE research_source_revision
         ADD COLUMN requested_url TEXT,
         ADD COLUMN resolved_url TEXT,
         ADD COLUMN retrieved_at TIMESTAMPTZ,
         DROP CONSTRAINT research_source_revision_kind_check,
         DROP CONSTRAINT research_source_revision_content_check,
         ADD CONSTRAINT research_source_revision_kind_check CHECK (kind IN ('note', 'file', 'web_page')),
         ADD CONSTRAINT research_source_revision_content_check CHECK (
           (kind = 'note' AND file_name IS NULL AND requested_url IS NULL AND resolved_url IS NULL
             AND retrieved_at IS NULL AND media_type = 'text/plain;charset=utf-8')
           OR
           (kind = 'file' AND file_name IS NOT NULL AND file_name <> '' AND requested_url IS NULL
             AND resolved_url IS NULL AND retrieved_at IS NULL
             AND media_type IN ('text/plain', 'text/markdown', 'text/csv', 'application/json'))
           OR
           (kind = 'web_page' AND file_name IS NULL AND requested_url IS NOT NULL AND requested_url <> ''
             AND resolved_url IS NOT NULL AND resolved_url <> '' AND retrieved_at IS NOT NULL
             AND media_type = 'text/html;charset=utf-8')
         )`,
    ],
  },
  {
    version: 19,
    name: "research_source_youtube_transcripts",
    statements: [
      `ALTER TABLE research_source DROP CONSTRAINT research_source_kind_check,
         ADD CONSTRAINT research_source_kind_check CHECK (kind IN ('note', 'file', 'web_page', 'youtube_transcript'))`,
      `ALTER TABLE research_source_revision
         ADD COLUMN video_id TEXT, ADD COLUMN video_url TEXT, ADD COLUMN transcript_language TEXT, ADD COLUMN transcript_kind TEXT,
         DROP CONSTRAINT research_source_revision_kind_check, DROP CONSTRAINT research_source_revision_content_check,
         ADD CONSTRAINT research_source_revision_kind_check CHECK (kind IN ('note', 'file', 'web_page', 'youtube_transcript')),
         ADD CONSTRAINT research_source_revision_content_check CHECK (
           (kind = 'note' AND file_name IS NULL AND requested_url IS NULL AND resolved_url IS NULL AND retrieved_at IS NULL AND video_id IS NULL AND video_url IS NULL AND transcript_language IS NULL AND transcript_kind IS NULL AND media_type = 'text/plain;charset=utf-8') OR
           (kind = 'file' AND file_name IS NOT NULL AND requested_url IS NULL AND resolved_url IS NULL AND retrieved_at IS NULL AND video_id IS NULL AND video_url IS NULL AND transcript_language IS NULL AND transcript_kind IS NULL AND media_type IN ('text/plain', 'text/markdown', 'text/csv', 'application/json')) OR
           (kind = 'web_page' AND file_name IS NULL AND requested_url IS NOT NULL AND resolved_url IS NOT NULL AND retrieved_at IS NOT NULL AND video_id IS NULL AND video_url IS NULL AND transcript_language IS NULL AND transcript_kind IS NULL AND media_type = 'text/html;charset=utf-8') OR
           (kind = 'youtube_transcript' AND file_name IS NULL AND requested_url IS NULL AND resolved_url IS NULL AND retrieved_at IS NOT NULL AND video_id IS NOT NULL AND video_url IS NOT NULL AND transcript_language IS NOT NULL AND transcript_kind IN ('manual', 'automatic') AND media_type = 'text/plain;charset=utf-8')
         )`,
    ],
  },
  {
    version: 20,
    name: "research_folders",
    statements: [
      `ALTER TABLE research_source_revision ADD CONSTRAINT research_source_revision_folder_member_key UNIQUE (project_id, source_id, revision_id)`,
      `CREATE TABLE research_folder (
         project_id TEXT NOT NULL, folder_id TEXT NOT NULL, name TEXT NOT NULL, current_revision_id TEXT NOT NULL,
         current_revision_number BIGINT NOT NULL CHECK (current_revision_number = 1), created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (project_id, folder_id),
         UNIQUE (project_id, folder_id, current_revision_id, current_revision_number))`,
      `CREATE TABLE research_folder_revision (
         project_id TEXT NOT NULL, folder_id TEXT NOT NULL, revision_id TEXT NOT NULL, revision_number BIGINT NOT NULL CHECK (revision_number = 1),
         created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (project_id, revision_id),
         UNIQUE (project_id, folder_id, revision_id),
         UNIQUE (project_id, folder_id, revision_id, revision_number),
         FOREIGN KEY (project_id, folder_id) REFERENCES research_folder (project_id, folder_id) DEFERRABLE INITIALLY DEFERRED)`,
      `ALTER TABLE research_folder ADD CONSTRAINT research_folder_current_revision_fkey
         FOREIGN KEY (project_id, folder_id, current_revision_id, current_revision_number)
         REFERENCES research_folder_revision (project_id, folder_id, revision_id, revision_number) DEFERRABLE INITIALLY DEFERRED`,
      `CREATE TABLE research_folder_member (
         project_id TEXT NOT NULL, folder_revision_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
         source_id TEXT NOT NULL, source_revision_id TEXT NOT NULL, file_name TEXT NOT NULL, content_hash TEXT NOT NULL,
         PRIMARY KEY (project_id, folder_revision_id, ordinal), UNIQUE (project_id, folder_revision_id, source_revision_id),
         FOREIGN KEY (project_id, folder_revision_id) REFERENCES research_folder_revision (project_id, revision_id),
         FOREIGN KEY (project_id, source_id, source_revision_id) REFERENCES research_source_revision (project_id, source_id, revision_id))`,
      `CREATE TABLE research_folder_ingest_idempotency (
         project_id TEXT NOT NULL, actor_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL,
         folder_id TEXT NOT NULL, revision_id TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, idempotency_key),
         FOREIGN KEY (project_id, folder_id) REFERENCES research_folder (project_id, folder_id),
         FOREIGN KEY (project_id, folder_id, revision_id) REFERENCES research_folder_revision (project_id, folder_id, revision_id))`,
      `CREATE INDEX research_folder_updated_idx ON research_folder (project_id, updated_at DESC, folder_id)`,
    ],
  },
  {
    version: 21,
    name: "research_folder_syntheses",
    statements: [
      `ALTER TABLE research_source DROP CONSTRAINT research_source_kind_check,
         ADD CONSTRAINT research_source_kind_check CHECK (kind IN ('note', 'file', 'web_page', 'youtube_transcript', 'folder_synthesis'))`,
      `ALTER TABLE research_source_revision
         ADD COLUMN folder_id TEXT, ADD COLUMN folder_revision_id TEXT, ADD COLUMN synthesis_instructions TEXT,
         ADD COLUMN synthesis_provider_id TEXT, ADD COLUMN synthesis_model_id TEXT,
         DROP CONSTRAINT research_source_revision_kind_check, DROP CONSTRAINT research_source_revision_content_check,
         ADD CONSTRAINT research_source_revision_kind_check CHECK (kind IN ('note', 'file', 'web_page', 'youtube_transcript', 'folder_synthesis')),
         ADD CONSTRAINT research_source_revision_content_check CHECK (
           (kind = 'note' AND file_name IS NULL AND requested_url IS NULL AND resolved_url IS NULL AND retrieved_at IS NULL AND video_id IS NULL AND video_url IS NULL AND transcript_language IS NULL AND transcript_kind IS NULL AND folder_id IS NULL AND folder_revision_id IS NULL AND synthesis_instructions IS NULL AND synthesis_provider_id IS NULL AND synthesis_model_id IS NULL AND media_type = 'text/plain;charset=utf-8') OR
           (kind = 'file' AND file_name IS NOT NULL AND requested_url IS NULL AND resolved_url IS NULL AND retrieved_at IS NULL AND video_id IS NULL AND video_url IS NULL AND transcript_language IS NULL AND transcript_kind IS NULL AND folder_id IS NULL AND folder_revision_id IS NULL AND synthesis_instructions IS NULL AND synthesis_provider_id IS NULL AND synthesis_model_id IS NULL AND media_type IN ('text/plain', 'text/markdown', 'text/csv', 'application/json')) OR
           (kind = 'web_page' AND file_name IS NULL AND requested_url IS NOT NULL AND resolved_url IS NOT NULL AND retrieved_at IS NOT NULL AND video_id IS NULL AND video_url IS NULL AND transcript_language IS NULL AND transcript_kind IS NULL AND folder_id IS NULL AND folder_revision_id IS NULL AND synthesis_instructions IS NULL AND synthesis_provider_id IS NULL AND synthesis_model_id IS NULL AND media_type = 'text/html;charset=utf-8') OR
           (kind = 'youtube_transcript' AND file_name IS NULL AND requested_url IS NULL AND resolved_url IS NULL AND retrieved_at IS NOT NULL AND video_id IS NOT NULL AND video_url IS NOT NULL AND transcript_language IS NOT NULL AND transcript_kind IN ('manual', 'automatic') AND folder_id IS NULL AND folder_revision_id IS NULL AND synthesis_instructions IS NULL AND synthesis_provider_id IS NULL AND synthesis_model_id IS NULL AND media_type = 'text/plain;charset=utf-8') OR
           (kind = 'folder_synthesis' AND file_name IS NULL AND requested_url IS NULL AND resolved_url IS NULL AND retrieved_at IS NULL AND video_id IS NULL AND video_url IS NULL AND transcript_language IS NULL AND transcript_kind IS NULL AND folder_id IS NOT NULL AND folder_revision_id IS NOT NULL AND synthesis_instructions IS NOT NULL AND synthesis_instructions <> '' AND synthesis_provider_id IS NOT NULL AND synthesis_provider_id <> '' AND (synthesis_model_id IS NULL OR synthesis_model_id <> '') AND media_type = 'text/markdown;charset=utf-8')
         ),
         ADD CONSTRAINT research_source_revision_folder_synthesis_fkey
           FOREIGN KEY (project_id, folder_id, folder_revision_id)
           REFERENCES research_folder_revision (project_id, folder_id, revision_id),
         ADD CONSTRAINT research_source_revision_synthesis_member_key
           UNIQUE (project_id, revision_id, folder_revision_id)`,
      `ALTER TABLE research_folder_member ADD CONSTRAINT research_folder_member_synthesis_key
         UNIQUE (project_id, folder_revision_id, ordinal, source_id, source_revision_id, file_name, content_hash)`,
      `CREATE TABLE research_folder_synthesis_member (
         project_id TEXT NOT NULL, synthesis_revision_id TEXT NOT NULL, folder_revision_id TEXT NOT NULL,
         ordinal INTEGER NOT NULL CHECK (ordinal >= 0), source_id TEXT NOT NULL, source_revision_id TEXT NOT NULL,
         file_name TEXT NOT NULL, content_hash TEXT NOT NULL, input_characters BIGINT NOT NULL CHECK (input_characters >= 1),
         processed_characters BIGINT NOT NULL CHECK (processed_characters >= 1 AND processed_characters <= input_characters),
         truncated BOOLEAN NOT NULL, summary TEXT NOT NULL CHECK (summary <> ''),
         PRIMARY KEY (project_id, synthesis_revision_id, ordinal),
         UNIQUE (project_id, synthesis_revision_id, source_revision_id),
         FOREIGN KEY (project_id, synthesis_revision_id, folder_revision_id)
           REFERENCES research_source_revision (project_id, revision_id, folder_revision_id),
         FOREIGN KEY (project_id, folder_revision_id, ordinal, source_id, source_revision_id, file_name, content_hash)
           REFERENCES research_folder_member (project_id, folder_revision_id, ordinal, source_id, source_revision_id, file_name, content_hash),
         CONSTRAINT research_folder_synthesis_member_truncation_check
           CHECK (truncated = (processed_characters < input_characters)))`,
      `CREATE INDEX research_folder_synthesis_idx
         ON research_source_revision (project_id, folder_id, created_at DESC, revision_id)
         WHERE kind = 'folder_synthesis'`,
    ],
  },
  {
    version: 22,
    name: "google_auth_sessions",
    statements: [
      `CREATE TABLE google_auth_identity (
         tenant_id TEXT NOT NULL, actor_id TEXT NOT NULL, google_subject TEXT NOT NULL,
         email TEXT NOT NULL, normalized_email TEXT NOT NULL, display_name TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL, last_login_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, actor_id), UNIQUE (tenant_id, google_subject),
         UNIQUE (tenant_id, normalized_email),
         CONSTRAINT google_auth_identity_email_check CHECK (
           email <> '' AND normalized_email = lower(email) AND normalized_email = btrim(normalized_email)
         ),
         CONSTRAINT google_auth_identity_subject_check CHECK (google_subject <> ''),
         CONSTRAINT google_auth_identity_name_check CHECK (display_name <> ''))`,
      `CREATE TABLE google_auth_login_attempt (
         tenant_id TEXT NOT NULL, state_hash TEXT NOT NULL, pkce_verifier TEXT NOT NULL,
         nonce TEXT NOT NULL, return_to TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, state_hash),
         CONSTRAINT google_auth_login_attempt_expiry_check CHECK (expires_at > created_at),
         CONSTRAINT google_auth_login_attempt_return_check CHECK (
           return_to LIKE '/%' AND return_to NOT LIKE '//%'
         ))`,
      `CREATE TABLE google_auth_session (
         tenant_id TEXT NOT NULL, token_hash TEXT NOT NULL, actor_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, token_hash),
         FOREIGN KEY (tenant_id, actor_id) REFERENCES google_auth_identity (tenant_id, actor_id),
         CONSTRAINT google_auth_session_expiry_check CHECK (expires_at > created_at))`,
      `CREATE INDEX google_auth_session_expiry_idx ON google_auth_session (expires_at)`,
      `CREATE INDEX google_auth_session_actor_idx ON google_auth_session (tenant_id, actor_id, expires_at DESC)`,
      `CREATE INDEX google_auth_login_attempt_expiry_idx ON google_auth_login_attempt (expires_at)`,
    ],
  },
  {
    version: 23,
    name: "image_artifact_revisions",
    statements: [
      `CREATE TABLE image_artifact (
         project_id TEXT NOT NULL, artifact_id TEXT NOT NULL, current_revision_id TEXT NOT NULL,
         created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
         deleted_at TIMESTAMPTZ,
         PRIMARY KEY (project_id, artifact_id),
         UNIQUE (project_id, artifact_id, current_revision_id),
         CONSTRAINT image_artifact_identity_check
           CHECK (project_id <> '' AND artifact_id <> '' AND current_revision_id <> '' AND created_by <> ''),
         CONSTRAINT image_artifact_time_check
           CHECK (created_at <= updated_at AND (deleted_at IS NULL OR deleted_at >= created_at))
       )`,
      `CREATE TABLE image_artifact_revision (
         project_id TEXT NOT NULL, artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL,
         revision_number BIGINT NOT NULL CHECK (revision_number >= 1), parent_revision_id TEXT,
         document JSONB NOT NULL, output_blob_hash TEXT NOT NULL, blob_class TEXT NOT NULL DEFAULT 'source' CHECK (blob_class = 'source'),
         media_type TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml')),
         width BIGINT NOT NULL CHECK (width >= 1 AND width <= 6144),
         height BIGINT NOT NULL CHECK (height >= 1 AND height <= 6144),
         size_bytes BIGINT NOT NULL CHECK (size_bytes >= 1 AND size_bytes <= 30000000),
         content_hash TEXT NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, revision_id),
         UNIQUE (project_id, artifact_id, revision_number),
         UNIQUE (project_id, artifact_id, revision_id),
         UNIQUE (project_id, artifact_id, revision_id, revision_number),
         CONSTRAINT image_artifact_revision_artifact_fkey
           FOREIGN KEY (project_id, artifact_id) REFERENCES image_artifact (project_id, artifact_id)
           DEFERRABLE INITIALLY DEFERRED,
         CONSTRAINT image_artifact_revision_parent_fkey
           FOREIGN KEY (project_id, artifact_id, parent_revision_id)
           REFERENCES image_artifact_revision (project_id, artifact_id, revision_id),
         CONSTRAINT image_artifact_revision_blob_fkey
           FOREIGN KEY (project_id, output_blob_hash, blob_class)
           REFERENCES content_blob (project_id, content_hash, blob_class),
         CONSTRAINT image_artifact_revision_document_check CHECK (
           jsonb_typeof(document) = 'object'
           AND document->>'id' IS NOT DISTINCT FROM revision_id
           AND document->>'artifactId' IS NOT DISTINCT FROM artifact_id
           AND (document->>'revisionNumber')::bigint = revision_number
           AND document->>'parentRevisionId' IS NOT DISTINCT FROM parent_revision_id
           AND document->>'contentHash' IS NOT DISTINCT FROM content_hash
           AND document->>'createdBy' IS NOT DISTINCT FROM created_by
           AND (document->>'createdAt')::timestamptz = created_at
         )
       )`,
      `ALTER TABLE image_artifact
         ADD CONSTRAINT image_artifact_current_revision_fkey
         FOREIGN KEY (project_id, artifact_id, current_revision_id)
         REFERENCES image_artifact_revision (project_id, artifact_id, revision_id)
         DEFERRABLE INITIALLY DEFERRED`,
      `CREATE TABLE image_artifact_write_idempotency (
         project_id TEXT NOT NULL, actor_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL, artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (project_id, actor_id, idempotency_key),
         CONSTRAINT image_artifact_write_artifact_fkey
           FOREIGN KEY (project_id, artifact_id) REFERENCES image_artifact (project_id, artifact_id),
         CONSTRAINT image_artifact_write_revision_fkey
           FOREIGN KEY (project_id, revision_id) REFERENCES image_artifact_revision (project_id, revision_id)
       )`,
      `CREATE INDEX image_artifact_updated_idx ON image_artifact (project_id, updated_at DESC, artifact_id)`,
      `CREATE INDEX image_artifact_revision_artifact_idx ON image_artifact_revision (project_id, artifact_id, revision_number DESC)`,
    ],
  },
  {
    version: 24,
    name: "prototype_artifact_restore_provenance",
    statements: [
      `ALTER TABLE prototype_artifact_revision
         ADD COLUMN restored_from_revision_id TEXT`,
      `ALTER TABLE prototype_artifact_revision
         ADD CONSTRAINT prototype_artifact_revision_scope_key
           UNIQUE (project_id, artifact_id, revision_id),
         ADD CONSTRAINT prototype_artifact_revision_restore_fkey
           FOREIGN KEY (project_id, artifact_id, restored_from_revision_id)
           REFERENCES prototype_artifact_revision (project_id, artifact_id, revision_id)`,
    ],
  },
  {
    version: 25,
    name: "project_workspace_memberships",
    statements: [
      `CREATE TABLE project_membership (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         email TEXT NOT NULL,
         normalized_email TEXT NOT NULL,
         display_name TEXT NOT NULL,
         role TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_by TEXT NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT project_membership_pkey PRIMARY KEY (tenant_id, project_id, actor_id),
         CONSTRAINT project_membership_identity_check CHECK (
           tenant_id <> '' AND project_id <> '' AND actor_id <> ''
           AND email <> '' AND normalized_email <> '' AND display_name <> ''
           AND created_by <> '' AND updated_by <> ''
         ),
         CONSTRAINT project_membership_email_check CHECK (
           normalized_email = lower(btrim(email))
         ),
         CONSTRAINT project_membership_role_check CHECK (
           role IN ('owner', 'editor', 'commenter', 'viewer')
         ),
         CONSTRAINT project_membership_time_check CHECK (created_at <= updated_at)
       )`,
      `CREATE INDEX project_membership_project_role_idx
         ON project_membership (tenant_id, project_id, role, actor_id)`,
      `CREATE INDEX project_membership_actor_idx
         ON project_membership (tenant_id, actor_id, project_id)`,
    ],
  },
  {
    version: 26,
    name: "project_access_requests",
    statements: [
      `CREATE TABLE project_access_request (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         request_id TEXT NOT NULL,
         requester_actor_id TEXT NOT NULL,
         email TEXT NOT NULL,
         normalized_email TEXT NOT NULL,
         display_name TEXT NOT NULL,
         requested_role TEXT NOT NULL,
         status TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         resolved_at TIMESTAMPTZ,
         resolved_by TEXT,
         resolved_role TEXT,
         CONSTRAINT project_access_request_pkey PRIMARY KEY (tenant_id, project_id, request_id),
         CONSTRAINT project_access_request_identity_check CHECK (
           tenant_id <> '' AND project_id <> '' AND request_id <> ''
           AND requester_actor_id <> '' AND email <> '' AND normalized_email <> ''
           AND display_name <> ''
         ),
         CONSTRAINT project_access_request_email_check CHECK (
           normalized_email = lower(btrim(email))
         ),
         CONSTRAINT project_access_request_requested_role_check CHECK (
           requested_role IN ('editor', 'commenter', 'viewer')
         ),
         CONSTRAINT project_access_request_status_check CHECK (
           status IN ('pending', 'approved', 'denied')
         ),
         CONSTRAINT project_access_request_resolved_role_check CHECK (
           resolved_role IS NULL OR resolved_role IN ('owner', 'editor', 'commenter', 'viewer')
         ),
         CONSTRAINT project_access_request_resolution_check CHECK (
           (status = 'pending' AND resolved_at IS NULL AND resolved_by IS NULL AND resolved_role IS NULL)
           OR (status = 'approved' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolved_role IS NOT NULL)
           OR (status = 'denied' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolved_role IS NULL)
         ),
         CONSTRAINT project_access_request_time_check CHECK (
           resolved_at IS NULL OR created_at <= resolved_at
         )
       )`,
      `CREATE UNIQUE INDEX project_access_request_one_pending_idx
         ON project_access_request (tenant_id, project_id, requester_actor_id)
         WHERE status = 'pending'`,
      `CREATE INDEX project_access_request_project_status_idx
         ON project_access_request (tenant_id, project_id, status, created_at, request_id)`,
      `CREATE TABLE project_access_request_create_idempotency (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         requester_actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         request_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, project_id, requester_actor_id, idempotency_key),
         CONSTRAINT project_access_request_create_request_fkey
           FOREIGN KEY (tenant_id, project_id, request_id)
           REFERENCES project_access_request (tenant_id, project_id, request_id)
       )`,
      `CREATE TABLE project_access_request_resolve_idempotency (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         resolver_actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         request_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, project_id, resolver_actor_id, idempotency_key),
         CONSTRAINT project_access_request_resolve_request_fkey
           FOREIGN KEY (tenant_id, project_id, request_id)
           REFERENCES project_access_request (tenant_id, project_id, request_id)
       )`,
      `CREATE TABLE project_membership_change_idempotency (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         owner_actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         subject_actor_id TEXT NOT NULL,
         result JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, project_id, owner_actor_id, idempotency_key),
         CONSTRAINT project_membership_change_result_check CHECK (
           jsonb_typeof(result) = 'object'
         )
      )`,
    ],
  },
  {
    version: 27,
    name: "canvas_comment_threads",
    statements: [
      `CREATE TABLE canvas_comment_thread (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         thread_id TEXT NOT NULL,
         anchor_kind TEXT NOT NULL,
         anchor_element_id TEXT,
         anchor_x DOUBLE PRECISION,
         anchor_y DOUBLE PRECISION,
         anchor_local_x DOUBLE PRECISION,
         anchor_local_y DOUBLE PRECISION,
         status TEXT NOT NULL,
         orphaned BOOLEAN NOT NULL DEFAULT FALSE,
         created_by TEXT NOT NULL,
         created_by_display_name TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         resolved_by TEXT,
         resolved_by_display_name TEXT,
         resolved_at TIMESTAMPTZ,
         CONSTRAINT canvas_comment_thread_pkey PRIMARY KEY (tenant_id, project_id, thread_id),
         CONSTRAINT canvas_comment_thread_identity_check CHECK (
           tenant_id <> '' AND project_id <> '' AND thread_id <> ''
           AND created_by <> '' AND created_by_display_name <> ''
         ),
         CONSTRAINT canvas_comment_thread_anchor_kind_check CHECK (
           anchor_kind IN ('element', 'coordinate')
         ),
         CONSTRAINT canvas_comment_thread_anchor_check CHECK (
           (
             anchor_kind = 'element'
             AND anchor_element_id IS NOT NULL AND anchor_element_id <> ''
             AND anchor_x IS NULL AND anchor_y IS NULL
             AND ((anchor_local_x IS NULL AND anchor_local_y IS NULL)
               OR (anchor_local_x IS NOT NULL AND anchor_local_y IS NOT NULL))
           )
           OR (
             anchor_kind = 'coordinate'
             AND anchor_element_id IS NULL
             AND anchor_x IS NOT NULL AND anchor_y IS NOT NULL
             AND anchor_local_x IS NULL AND anchor_local_y IS NULL
           )
         ),
         CONSTRAINT canvas_comment_thread_anchor_finite_check CHECK (
           (anchor_x IS NULL OR anchor_x BETWEEN -1000000 AND 1000000)
           AND (anchor_y IS NULL OR anchor_y BETWEEN -1000000 AND 1000000)
           AND (anchor_local_x IS NULL OR anchor_local_x BETWEEN -1000000 AND 1000000)
           AND (anchor_local_y IS NULL OR anchor_local_y BETWEEN -1000000 AND 1000000)
         ),
         CONSTRAINT canvas_comment_thread_status_check CHECK (
           status IN ('open', 'resolved')
         ),
         CONSTRAINT canvas_comment_thread_resolution_check CHECK (
           (status = 'open' AND resolved_by IS NULL AND resolved_by_display_name IS NULL AND resolved_at IS NULL AND orphaned = FALSE)
           OR (status = 'resolved' AND resolved_by IS NOT NULL AND resolved_by_display_name IS NOT NULL AND resolved_at IS NOT NULL)
         ),
         CONSTRAINT canvas_comment_thread_orphan_check CHECK (
           orphaned = FALSE OR (anchor_kind = 'element' AND status = 'resolved')
         ),
         CONSTRAINT canvas_comment_thread_time_check CHECK (
           created_at <= updated_at AND (resolved_at IS NULL OR created_at <= resolved_at)
         )
       )`,
      `CREATE INDEX canvas_comment_thread_project_status_idx
         ON canvas_comment_thread (tenant_id, project_id, status, updated_at DESC, thread_id)`,
      `CREATE INDEX canvas_comment_thread_element_idx
         ON canvas_comment_thread (tenant_id, project_id, anchor_element_id)
         WHERE anchor_kind = 'element'`,
      `CREATE TABLE canvas_comment_message (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         thread_id TEXT NOT NULL,
         message_id TEXT NOT NULL,
         author_actor_id TEXT NOT NULL,
         author_display_name TEXT NOT NULL,
         body TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT canvas_comment_message_pkey PRIMARY KEY (tenant_id, project_id, thread_id, message_id),
         CONSTRAINT canvas_comment_message_thread_fkey
           FOREIGN KEY (tenant_id, project_id, thread_id)
           REFERENCES canvas_comment_thread (tenant_id, project_id, thread_id),
         CONSTRAINT canvas_comment_message_content_check CHECK (
           message_id <> '' AND author_actor_id <> '' AND author_display_name <> ''
           AND length(btrim(body)) BETWEEN 1 AND 4000
         )
       )`,
      `CREATE INDEX canvas_comment_message_thread_time_idx
         ON canvas_comment_message (tenant_id, project_id, thread_id, created_at, message_id)`,
      `CREATE TABLE canvas_comment_write_idempotency (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         operation TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         result JSONB NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT canvas_comment_write_idempotency_pkey
           PRIMARY KEY (tenant_id, project_id, actor_id, idempotency_key),
         CONSTRAINT canvas_comment_write_operation_check CHECK (
           operation IN ('create_thread', 'reply', 'change_status')
         ),
         CONSTRAINT canvas_comment_write_result_check CHECK (
           jsonb_typeof(result) = 'object'
         )
       )`,
      `CREATE TABLE canvas_comment_activity (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         event_id TEXT NOT NULL,
         thread_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         actor_display_name TEXT NOT NULL,
         event_type TEXT NOT NULL,
         occurred_at TIMESTAMPTZ NOT NULL,
         detail JSONB NOT NULL,
         CONSTRAINT canvas_comment_activity_pkey PRIMARY KEY (tenant_id, project_id, event_id),
         CONSTRAINT canvas_comment_activity_thread_fkey
           FOREIGN KEY (tenant_id, project_id, thread_id)
           REFERENCES canvas_comment_thread (tenant_id, project_id, thread_id),
         CONSTRAINT canvas_comment_activity_event_check CHECK (
           event_type IN ('thread_created', 'reply_created', 'thread_resolved', 'thread_reopened', 'thread_orphaned')
         ),
         CONSTRAINT canvas_comment_activity_detail_check CHECK (
           actor_id <> '' AND actor_display_name <> '' AND jsonb_typeof(detail) = 'object'
         )
       )`,
      `CREATE INDEX canvas_comment_activity_project_time_idx
         ON canvas_comment_activity (tenant_id, project_id, occurred_at, event_id)`,
    ],
  },
  {
    version: 28,
    name: "project_share_links",
    statements: [
      `CREATE TABLE project_share_link (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         link_id TEXT NOT NULL,
         target_kind TEXT NOT NULL,
         target_label TEXT NOT NULL,
         target_artifact_id TEXT,
         target_revision_id TEXT,
         target_revision_number BIGINT,
         target_board_id TEXT,
         target_snapshot_id TEXT,
         target_board_sequence BIGINT,
         audience TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_by_display_name TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL,
         revoked_by TEXT,
         revoked_by_display_name TEXT,
         revoked_at TIMESTAMPTZ,
         CONSTRAINT project_share_link_pkey PRIMARY KEY (tenant_id, project_id, link_id),
         CONSTRAINT project_share_link_global_id_key UNIQUE (link_id),
         CONSTRAINT project_share_link_identity_check CHECK (
           tenant_id <> '' AND project_id <> '' AND link_id <> ''
           AND target_label <> '' AND created_by <> '' AND created_by_display_name <> ''
         ),
         CONSTRAINT project_share_link_target_kind_check CHECK (
           target_kind IN ('artifact_revision', 'board_snapshot')
         ),
         CONSTRAINT project_share_link_target_check CHECK (
           (
             target_kind = 'artifact_revision'
             AND target_artifact_id IS NOT NULL AND target_artifact_id <> ''
             AND target_revision_id IS NOT NULL AND target_revision_id <> ''
             AND target_revision_number IS NOT NULL AND target_revision_number >= 1
             AND target_board_id IS NULL AND target_snapshot_id IS NULL AND target_board_sequence IS NULL
           )
           OR (
             target_kind = 'board_snapshot'
             AND target_artifact_id IS NULL AND target_revision_id IS NULL AND target_revision_number IS NULL
             AND target_board_id IS NOT NULL AND target_board_id <> ''
             AND target_snapshot_id IS NOT NULL AND target_snapshot_id <> ''
             AND target_board_sequence IS NOT NULL AND target_board_sequence >= 0
           )
         ),
         CONSTRAINT project_share_link_audience_check CHECK (audience = 'project_members'),
         CONSTRAINT project_share_link_expiry_check CHECK (
           created_at < expires_at AND expires_at <= created_at + INTERVAL '90 days'
         ),
         CONSTRAINT project_share_link_revocation_check CHECK (
           (revoked_at IS NULL AND revoked_by IS NULL AND revoked_by_display_name IS NULL)
           OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revoked_by <> ''
             AND revoked_by_display_name IS NOT NULL AND revoked_by_display_name <> ''
             AND created_at <= revoked_at)
         ),
         CONSTRAINT project_share_link_artifact_fkey
           FOREIGN KEY (project_id, target_artifact_id, target_revision_id)
           REFERENCES prototype_artifact_revision (project_id, artifact_id, revision_id),
         CONSTRAINT project_share_link_snapshot_fkey
           FOREIGN KEY (target_snapshot_id) REFERENCES board_snapshot (snapshot_id)
       )`,
      `CREATE INDEX project_share_link_project_status_idx
         ON project_share_link (tenant_id, project_id, created_at DESC, link_id)`,
      `CREATE INDEX project_share_link_expiry_idx
         ON project_share_link (expires_at) WHERE revoked_at IS NULL`,
      `CREATE TABLE project_share_link_write_idempotency (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         operation TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         link_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT project_share_link_write_idempotency_pkey
           PRIMARY KEY (tenant_id, project_id, actor_id, idempotency_key),
         CONSTRAINT project_share_link_write_operation_check CHECK (
           operation IN ('create', 'revoke')
         ),
         CONSTRAINT project_share_link_write_link_fkey
           FOREIGN KEY (tenant_id, project_id, link_id)
           REFERENCES project_share_link (tenant_id, project_id, link_id)
      )`,
    ],
  },
  {
    version: 29,
    name: "project_api_tokens",
    statements: [
      `CREATE TABLE project_api_token (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         token_id TEXT NOT NULL,
         token_hash TEXT NOT NULL,
         name TEXT NOT NULL,
         scope TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL,
         last_used_at TIMESTAMPTZ,
         revoked_by TEXT,
         revoked_at TIMESTAMPTZ,
         CONSTRAINT project_api_token_pkey PRIMARY KEY (tenant_id, project_id, token_id),
         CONSTRAINT project_api_token_hash_key UNIQUE (token_hash),
         CONSTRAINT project_api_token_identity_check CHECK (
           tenant_id <> '' AND project_id <> '' AND token_id <> ''
           AND token_hash ~ '^sha256:[0-9a-f]{64}$'
           AND length(btrim(name)) BETWEEN 1 AND 80 AND created_by <> ''
         ),
         CONSTRAINT project_api_token_scope_check CHECK (scope IN ('read', 'write')),
         CONSTRAINT project_api_token_expiry_check CHECK (
           created_at < expires_at AND expires_at <= created_at + INTERVAL '365 days'
         ),
         CONSTRAINT project_api_token_usage_check CHECK (
           last_used_at IS NULL OR last_used_at >= created_at
         ),
         CONSTRAINT project_api_token_revocation_check CHECK (
           (revoked_at IS NULL AND revoked_by IS NULL)
           OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revoked_by <> ''
             AND revoked_at >= created_at)
         ),
         CONSTRAINT project_api_token_creator_fkey
           FOREIGN KEY (tenant_id, project_id, created_by)
           REFERENCES project_membership (tenant_id, project_id, actor_id)
           ON DELETE CASCADE
       )`,
      `CREATE INDEX project_api_token_project_idx
         ON project_api_token (tenant_id, project_id, created_at DESC, token_id)`,
      `CREATE INDEX project_api_token_active_expiry_idx
         ON project_api_token (expires_at) WHERE revoked_at IS NULL`,
    ],
  },
  {
    version: 30,
    name: "project_webhooks",
    statements: [
      `CREATE TABLE project_webhook_subscription (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         subscription_id TEXT NOT NULL,
         name TEXT NOT NULL,
         endpoint_url TEXT NOT NULL,
         event_types TEXT[] NOT NULL,
         status TEXT NOT NULL,
         cursor_sequence BIGINT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         disabled_by TEXT,
         disabled_at TIMESTAMPTZ,
         CONSTRAINT project_webhook_subscription_pkey
           PRIMARY KEY (tenant_id, project_id, subscription_id),
         CONSTRAINT project_webhook_subscription_identity_check CHECK (
           tenant_id <> '' AND project_id <> '' AND subscription_id <> ''
           AND length(btrim(name)) BETWEEN 1 AND 80
           AND length(endpoint_url) BETWEEN 1 AND 2048
           AND cardinality(event_types) BETWEEN 1 AND 32
           AND cursor_sequence >= 0 AND created_by <> ''
         ),
         CONSTRAINT project_webhook_subscription_status_check CHECK (
           status IN ('active', 'disabled')
         ),
         CONSTRAINT project_webhook_subscription_disable_check CHECK (
           (status = 'active' AND disabled_by IS NULL AND disabled_at IS NULL)
           OR (status = 'disabled' AND disabled_by IS NOT NULL AND disabled_by <> ''
             AND disabled_at IS NOT NULL AND disabled_at >= created_at)
         )
       )`,
      `CREATE INDEX project_webhook_subscription_project_idx
         ON project_webhook_subscription
         (tenant_id, project_id, status, created_at DESC, subscription_id)`,
      `CREATE TABLE project_webhook_create_idempotency (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         subscription_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT project_webhook_create_idempotency_pkey
           PRIMARY KEY (tenant_id, project_id, actor_id, idempotency_key),
         CONSTRAINT project_webhook_create_subscription_fkey
           FOREIGN KEY (tenant_id, project_id, subscription_id)
           REFERENCES project_webhook_subscription (tenant_id, project_id, subscription_id)
       )`,
      `CREATE TABLE project_webhook_delivery (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         subscription_id TEXT NOT NULL,
         delivery_id TEXT NOT NULL,
         event_id TEXT NOT NULL,
         event_sequence BIGINT NOT NULL,
         event_type TEXT NOT NULL,
         endpoint_url TEXT NOT NULL,
         payload JSONB NOT NULL,
         status TEXT NOT NULL,
         attempt_count INTEGER NOT NULL DEFAULT 0,
         next_attempt_at TIMESTAMPTZ NOT NULL,
         last_attempt_at TIMESTAMPTZ,
         delivered_at TIMESTAMPTZ,
         last_status_code INTEGER,
         last_error_code TEXT,
         lease_token TEXT,
         lease_until TIMESTAMPTZ,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT project_webhook_delivery_pkey
           PRIMARY KEY (tenant_id, project_id, delivery_id),
         CONSTRAINT project_webhook_delivery_event_key
           UNIQUE (tenant_id, project_id, subscription_id, event_id),
         CONSTRAINT project_webhook_delivery_subscription_fkey
           FOREIGN KEY (tenant_id, project_id, subscription_id)
           REFERENCES project_webhook_subscription (tenant_id, project_id, subscription_id),
         CONSTRAINT project_webhook_delivery_identity_check CHECK (
           delivery_id <> '' AND event_id <> '' AND event_sequence >= 1
           AND event_type <> '' AND endpoint_url <> ''
           AND jsonb_typeof(payload) = 'object'
           AND attempt_count BETWEEN 0 AND 8
         ),
         CONSTRAINT project_webhook_delivery_status_check CHECK (
           status IN ('pending', 'retrying', 'delivered', 'failed')
         ),
         CONSTRAINT project_webhook_delivery_state_check CHECK (
           (status IN ('pending', 'retrying') AND delivered_at IS NULL)
           OR (status = 'delivered' AND delivered_at IS NOT NULL)
           OR (status = 'failed' AND delivered_at IS NULL)
         ),
         CONSTRAINT project_webhook_delivery_lease_check CHECK (
           (lease_token IS NULL AND lease_until IS NULL)
           OR (lease_token IS NOT NULL AND lease_token <> '' AND lease_until IS NOT NULL)
         )
       )`,
      `CREATE INDEX project_webhook_delivery_due_idx
         ON project_webhook_delivery (next_attempt_at, event_sequence, delivery_id)
         WHERE status IN ('pending', 'retrying')`,
      `CREATE INDEX project_webhook_delivery_project_idx
         ON project_webhook_delivery
         (tenant_id, project_id, created_at DESC, delivery_id)`,
      `CREATE TABLE project_webhook_delivery_attempt (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         delivery_id TEXT NOT NULL,
         attempt_number INTEGER NOT NULL,
         attempted_at TIMESTAMPTZ NOT NULL,
         signed_at BIGINT NOT NULL,
         outcome TEXT NOT NULL,
         status_code INTEGER,
         error_code TEXT,
         CONSTRAINT project_webhook_delivery_attempt_pkey
           PRIMARY KEY (tenant_id, project_id, delivery_id, attempt_number),
         CONSTRAINT project_webhook_delivery_attempt_delivery_fkey
           FOREIGN KEY (tenant_id, project_id, delivery_id)
           REFERENCES project_webhook_delivery (tenant_id, project_id, delivery_id),
         CONSTRAINT project_webhook_delivery_attempt_number_check CHECK (
           attempt_number BETWEEN 1 AND 8 AND signed_at >= 0
         ),
         CONSTRAINT project_webhook_delivery_attempt_outcome_check CHECK (
           outcome IN ('delivered', 'retrying', 'failed')
         )
      )`,
    ],
  },
  {
    version: 31,
    name: "workflow_schedules",
    statements: [
      `CREATE TABLE workflow_schedule (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         schedule_id TEXT NOT NULL,
         graph_id TEXT NOT NULL,
         name TEXT NOT NULL,
         cadence JSONB NOT NULL,
         policy JSONB NOT NULL,
         status TEXT NOT NULL,
         next_run_at TIMESTAMPTZ NOT NULL,
         last_triggered_at TIMESTAMPTZ,
         last_run_id TEXT,
         created_by TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_by TEXT NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         paused_by TEXT,
         paused_at TIMESTAMPTZ,
         lease_token TEXT,
         lease_until TIMESTAMPTZ,
         CONSTRAINT workflow_schedule_pkey
           PRIMARY KEY (tenant_id, project_id, schedule_id),
         CONSTRAINT workflow_schedule_graph_fkey
           FOREIGN KEY (project_id, graph_id)
           REFERENCES workflow_graph (project_id, graph_id),
         CONSTRAINT workflow_schedule_identity_check CHECK (
           tenant_id <> '' AND project_id <> '' AND schedule_id <> '' AND graph_id <> ''
           AND length(btrim(name)) BETWEEN 1 AND 80
           AND created_by <> '' AND updated_by <> ''
         ),
         CONSTRAINT workflow_schedule_json_check CHECK (
           jsonb_typeof(cadence) = 'object' AND jsonb_typeof(policy) = 'object'
         ),
         CONSTRAINT workflow_schedule_status_check CHECK (
           status IN ('active', 'paused')
         ),
         CONSTRAINT workflow_schedule_pause_check CHECK (
           (status = 'active' AND paused_by IS NULL AND paused_at IS NULL)
           OR (status = 'paused' AND paused_by IS NOT NULL AND paused_by <> ''
             AND paused_at IS NOT NULL AND paused_at >= created_at)
         ),
         CONSTRAINT workflow_schedule_time_check CHECK (
           created_at <= updated_at
           AND next_run_at > created_at
           AND (last_triggered_at IS NULL OR last_triggered_at >= created_at)
         ),
         CONSTRAINT workflow_schedule_last_run_check CHECK (
           (last_triggered_at IS NULL AND last_run_id IS NULL)
           OR last_triggered_at IS NOT NULL
         ),
         CONSTRAINT workflow_schedule_lease_check CHECK (
           (lease_token IS NULL AND lease_until IS NULL)
           OR (lease_token IS NOT NULL AND lease_token <> '' AND lease_until IS NOT NULL)
         )
       )`,
      `CREATE INDEX workflow_schedule_due_idx
         ON workflow_schedule (next_run_at, schedule_id)
         WHERE status = 'active'`,
      `CREATE INDEX workflow_schedule_graph_idx
         ON workflow_schedule
         (tenant_id, project_id, graph_id, status, created_at DESC, schedule_id)`,
      `CREATE TABLE workflow_schedule_create_idempotency (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         idempotency_key TEXT NOT NULL,
         request_hash TEXT NOT NULL,
         schedule_id TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         CONSTRAINT workflow_schedule_create_idempotency_pkey
           PRIMARY KEY (tenant_id, project_id, actor_id, idempotency_key),
         CONSTRAINT workflow_schedule_create_schedule_fkey
           FOREIGN KEY (tenant_id, project_id, schedule_id)
           REFERENCES workflow_schedule (tenant_id, project_id, schedule_id)
       )`,
      `CREATE TABLE workflow_schedule_trigger (
         tenant_id TEXT NOT NULL,
         project_id TEXT NOT NULL,
         schedule_id TEXT NOT NULL,
         trigger_id TEXT NOT NULL,
         scheduled_for TIMESTAMPTZ NOT NULL,
         triggered_at TIMESTAMPTZ NOT NULL,
         status TEXT NOT NULL,
         graph_version BIGINT,
         run_id TEXT,
         error_code TEXT,
         CONSTRAINT workflow_schedule_trigger_pkey
           PRIMARY KEY (tenant_id, project_id, trigger_id),
         CONSTRAINT workflow_schedule_trigger_occurrence_key
           UNIQUE (tenant_id, project_id, schedule_id, scheduled_for),
         CONSTRAINT workflow_schedule_trigger_schedule_fkey
           FOREIGN KEY (tenant_id, project_id, schedule_id)
           REFERENCES workflow_schedule (tenant_id, project_id, schedule_id),
         CONSTRAINT workflow_schedule_trigger_run_fkey
           FOREIGN KEY (project_id, run_id)
           REFERENCES workflow_run (project_id, run_id),
         CONSTRAINT workflow_schedule_trigger_identity_check CHECK (
           trigger_id <> '' AND scheduled_for <= triggered_at
         ),
         CONSTRAINT workflow_schedule_trigger_status_check CHECK (
           status IN ('run_created', 'failed')
         ),
         CONSTRAINT workflow_schedule_trigger_result_check CHECK (
           (status = 'run_created' AND graph_version IS NOT NULL AND graph_version >= 1
             AND run_id IS NOT NULL AND run_id <> '' AND error_code IS NULL)
           OR (status = 'failed' AND run_id IS NULL
             AND error_code IS NOT NULL AND error_code <> '')
         )
       )`,
      `CREATE INDEX workflow_schedule_trigger_history_idx
         ON workflow_schedule_trigger
         (tenant_id, project_id, schedule_id, scheduled_for DESC, trigger_id)`,
    ],
  },
  {
    version: 32,
    name: "user_model_connections",
    statements: [
      `CREATE TABLE user_model_connection (
         tenant_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         version BIGINT NOT NULL CHECK (version >= 1),
         protocol TEXT NOT NULL CHECK (protocol IN ('openai-responses', 'openai-chat-completions')),
         base_url TEXT NOT NULL,
         model_id TEXT NOT NULL,
         timeout_ms BIGINT NOT NULL CHECK (timeout_ms >= 5000 AND timeout_ms <= 300000),
         credential_envelope JSONB,
         verified_at TIMESTAMPTZ NOT NULL,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, actor_id),
         CONSTRAINT user_model_connection_identity_check CHECK (
           tenant_id <> '' AND actor_id <> '' AND base_url <> '' AND model_id <> ''
         ),
         CONSTRAINT user_model_connection_time_check CHECK (
           created_at <= verified_at AND verified_at <= updated_at
         ),
         CONSTRAINT user_model_connection_envelope_check CHECK (
           credential_envelope IS NULL OR jsonb_typeof(credential_envelope) = 'object'
         )
       )`,
    ],
  },
  {
    version: 33,
    name: "github_copilot_connections",
    statements: [
      `CREATE SEQUENCE github_copilot_connection_version AS BIGINT MAXVALUE 9007199254740991 NO CYCLE`,
      `CREATE TABLE user_github_copilot_connection (
         tenant_id TEXT NOT NULL,
         actor_id TEXT NOT NULL,
         version BIGINT NOT NULL DEFAULT nextval('github_copilot_connection_version') CHECK (version >= 1 AND version <= 9007199254740991),
         authorization_id TEXT NOT NULL CHECK (authorization_id <> ''),
         credential_version TEXT NOT NULL CHECK (credential_version <> ''),
         github_user_id TEXT NOT NULL CHECK (github_user_id <> ''),
         github_login TEXT NOT NULL CHECK (github_login <> ''),
         credential_envelope JSONB NOT NULL CHECK (jsonb_typeof(credential_envelope) = 'object'),
         selected BOOLEAN NOT NULL DEFAULT false,
         model_id TEXT CHECK (model_id <> ''),
         timeout_ms BIGINT NOT NULL CHECK (timeout_ms >= 5000 AND timeout_ms <= 300000),
         verified_at TIMESTAMPTZ,
         created_at TIMESTAMPTZ NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, actor_id),
         CHECK (tenant_id <> '' AND actor_id <> ''),
         CHECK (NOT selected OR (model_id IS NOT NULL AND verified_at IS NOT NULL)),
         CHECK (created_at <= updated_at AND (verified_at IS NULL OR (created_at <= verified_at AND verified_at <= updated_at)))
       )`,
      `CREATE TABLE github_copilot_oauth_attempt (
         tenant_id TEXT NOT NULL CHECK (tenant_id <> ''),
         actor_id TEXT NOT NULL CHECK (actor_id <> ''),
         state_hash TEXT NOT NULL CHECK (state_hash <> ''),
         browser_token_hash TEXT NOT NULL CHECK (browser_token_hash <> ''),
         code_verifier TEXT NOT NULL CHECK (char_length(code_verifier) BETWEEN 43 AND 128),
         expected_version BIGINT NOT NULL CHECK (expected_version >= 0),
         expected_authorization_id TEXT CHECK (expected_authorization_id <> ''),
         expires_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, state_hash)
       )`,
      `CREATE INDEX github_copilot_oauth_attempt_expiry_idx ON github_copilot_oauth_attempt (expires_at)`,
    ],
  },
  {
    version: 34,
    name: "canvas_sessions_and_board_comments",
    statements: [
      `CREATE TABLE canvas (
         canvas_id TEXT PRIMARY KEY CHECK (length(btrim(canvas_id)) BETWEEN 1 AND 240),
         tenant_id TEXT NOT NULL CHECK (length(btrim(tenant_id)) BETWEEN 1 AND 240),
         project_id TEXT NOT NULL CHECK (length(btrim(project_id)) BETWEEN 1 AND 240),
         title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 320),
         intent TEXT NOT NULL CHECK (length(intent) <= 20000),
         created_by TEXT NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 240),
         created_at TIMESTAMPTZ NOT NULL
       )`,
      `CREATE INDEX canvas_project_idx ON canvas (tenant_id, project_id, created_at DESC, canvas_id)`,
      `ALTER TABLE canvas_comment_thread ADD COLUMN board_id TEXT CHECK (board_id <> '')`,
      `CREATE INDEX canvas_comment_thread_board_status_idx
         ON canvas_comment_thread (tenant_id, project_id, board_id, status, updated_at DESC, thread_id)`,
      `ALTER TABLE canvas_comment_write_idempotency ADD COLUMN board_id TEXT CHECK (board_id <> '')`,
      `ALTER TABLE canvas_comment_write_idempotency DROP CONSTRAINT canvas_comment_write_idempotency_pkey`,
      `ALTER TABLE canvas_comment_write_idempotency
         ADD CONSTRAINT canvas_comment_write_idempotency_scope_key
         UNIQUE NULLS NOT DISTINCT (tenant_id, project_id, board_id, actor_id, idempotency_key)`,
    ],
  },
  {
    version: 35,
    name: "personal_workspaces",
    statements: [
      `CREATE TABLE user_personal_workspace (
         tenant_id TEXT NOT NULL CHECK (tenant_id <> ''),
         actor_id TEXT NOT NULL CHECK (actor_id <> ''),
         project_id TEXT NOT NULL CHECK (project_id <> ''),
         board_id TEXT NOT NULL CHECK (board_id <> ''),
         created_at TIMESTAMPTZ NOT NULL,
         PRIMARY KEY (tenant_id, actor_id),
         UNIQUE (tenant_id, project_id),
         UNIQUE (tenant_id, board_id),
         FOREIGN KEY (tenant_id, project_id, actor_id)
           REFERENCES project_membership (tenant_id, project_id, actor_id)
       )`,
    ],
  },
  {
    version: 36,
    name: "html_app_artifacts",
    statements: [
      `ALTER TABLE prototype_artifact DROP CONSTRAINT prototype_artifact_kind_check`,
      `ALTER TABLE prototype_artifact ADD CONSTRAINT prototype_artifact_kind_check CHECK (kind IN ('ui', 'html', 'diagram', 'blank'))`,
    ],
  },
  {
    version: 37,
    name: "durable_canvas_generations",
    statements: [
      `CREATE TABLE canvas_generation_run (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, board_id TEXT NOT NULL,
         generation_id TEXT NOT NULL, prototype_id TEXT NOT NULL, actor_id TEXT NOT NULL,
         request JSONB NOT NULL CHECK (jsonb_typeof(request) = 'object'),
         provider_input JSONB, checkpoint JSONB, progress JSONB,
         page_previews JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(page_previews) = 'object'),
         status TEXT NOT NULL CHECK (status IN ('running', 'interrupted', 'failed', 'completed')),
         failure JSONB, owner_token TEXT, lease_expires_at TIMESTAMPTZ,
         created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
         updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
         PRIMARY KEY (tenant_id, project_id, board_id, generation_id),
         CHECK ((status = 'running') = (owner_token IS NOT NULL AND lease_expires_at IS NOT NULL))
       )`,
      `CREATE INDEX canvas_generation_run_board_idx ON canvas_generation_run (tenant_id, project_id, board_id, created_at)`,
    ],
  },
  {
    version: 38,
    name: "canvas_soft_deletion",
    statements: [
      `ALTER TABLE canvas ADD COLUMN deleted_at TIMESTAMPTZ`,
    ],
  },
  {
    version: 39,
    name: "prototype_artifact_fork_origin",
    statements: [
      `CREATE TABLE prototype_artifact_fork (
         artifact_id TEXT PRIMARY KEY REFERENCES prototype_artifact (artifact_id),
         project_id TEXT NOT NULL,
         source_artifact_id TEXT NOT NULL,
         source_revision_id TEXT NOT NULL,
         CHECK (artifact_id <> source_artifact_id),
         FOREIGN KEY (project_id, source_artifact_id, source_revision_id)
           REFERENCES prototype_artifact_revision (project_id, artifact_id, revision_id)
       )`,
    ],
  },
  {
    version: 40,
    name: "repeated_board_history_compensation",
    statements: [
      // Keep every accepted compensation identity for replay. The transaction
      // primary key and original self-check still prevent role reuse.
      `ALTER TABLE undo_transaction_role DROP CONSTRAINT undo_transaction_role_original_role_key`,
      `CREATE INDEX undo_transaction_role_lineage_idx ON undo_transaction_role (original_transaction_id, role)`,
    ],
  },
  {
    version: 41,
    name: "native_artifact_resources_and_private_drafts",
    statements: [
      `CREATE TABLE artifact_resource_upload (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, actor_id TEXT NOT NULL, upload_id TEXT NOT NULL,
         scope_id TEXT NOT NULL, content_hash TEXT NOT NULL, media_type TEXT NOT NULL,
         size_bytes BIGINT NOT NULL CHECK (size_bytes BETWEEN 1 AND 8388608),
         created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
         PRIMARY KEY (tenant_id, project_id, actor_id, upload_id), UNIQUE (project_id, scope_id)
       )`,
      `CREATE INDEX artifact_resource_upload_expiry_idx ON artifact_resource_upload (expires_at)`,
      `CREATE TABLE artifact_revision_resource (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL,
         content_hash TEXT NOT NULL, media_type TEXT NOT NULL, size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
         blob_class TEXT NOT NULL DEFAULT 'source' CHECK (blob_class = 'source'),
         PRIMARY KEY (tenant_id, project_id, revision_id, content_hash),
         FOREIGN KEY (project_id, artifact_id, revision_id) REFERENCES prototype_artifact_revision (project_id, artifact_id, revision_id),
         FOREIGN KEY (project_id, content_hash, blob_class) REFERENCES content_blob (project_id, content_hash, blob_class)
       )`,
      `CREATE TABLE artifact_edit_draft (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, actor_id TEXT NOT NULL, draft_id TEXT NOT NULL,
         artifact_id TEXT NOT NULL, base_revision_id TEXT, draft_version BIGINT NOT NULL CHECK (draft_version > 0),
         editor_edit_sequence BIGINT CHECK (editor_edit_sequence >= 0),
         scope_id TEXT NOT NULL, document JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > updated_at), discarded_at TIMESTAMPTZ,
         PRIMARY KEY (tenant_id, project_id, actor_id, draft_id), UNIQUE (project_id, scope_id),
         FOREIGN KEY (project_id, artifact_id, base_revision_id) REFERENCES prototype_artifact_revision (project_id, artifact_id, revision_id)
       )`,
      `CREATE INDEX artifact_edit_draft_expiry_idx ON artifact_edit_draft (expires_at)`,
      `CREATE TABLE artifact_draft_resource (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, actor_id TEXT NOT NULL, draft_id TEXT NOT NULL,
         scope_id TEXT NOT NULL, content_hash TEXT NOT NULL, media_type TEXT NOT NULL,
         size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
         PRIMARY KEY (tenant_id, project_id, actor_id, draft_id, content_hash),
         FOREIGN KEY (tenant_id, project_id, actor_id, draft_id) REFERENCES artifact_edit_draft (tenant_id, project_id, actor_id, draft_id)
       )`,
      `CREATE TABLE artifact_draft_checkpoint (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, actor_id TEXT NOT NULL, draft_id TEXT NOT NULL,
         mutation_id TEXT NOT NULL, request_hash TEXT NOT NULL, result JSONB NOT NULL,
         PRIMARY KEY (tenant_id, project_id, actor_id, draft_id, mutation_id),
         FOREIGN KEY (tenant_id, project_id, actor_id, draft_id) REFERENCES artifact_edit_draft (tenant_id, project_id, actor_id, draft_id)
       )`,
    ],
  },
  {
    version: 42,
    name: "native_artifact_document_kinds",
    statements: [
      `ALTER TABLE prototype_artifact DROP CONSTRAINT prototype_artifact_kind_check`,
      `ALTER TABLE prototype_artifact ADD CONSTRAINT prototype_artifact_kind_check CHECK (kind IN ('ui', 'html', 'diagram', 'blank', 'poster', 'scene'))`,
    ],
  },
  {
    version: 43,
    name: "durable_native_artifact_exports",
    statements: [
      `CREATE TABLE artifact_export_job (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, export_id TEXT NOT NULL,
         actor_id TEXT NOT NULL, auth_context JSONB NOT NULL, idempotency_key TEXT NOT NULL,
         artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL REFERENCES prototype_artifact_revision(revision_id),
         kind TEXT NOT NULL CHECK (kind IN ('poster', 'scene')),
         request JSONB NOT NULL, request_hash TEXT NOT NULL,
         source_content_hash TEXT NOT NULL, resource_manifest_hash TEXT NOT NULL, options_hash TEXT NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
         result JSONB, failure JSONB, lease_token TEXT, lease_expires_at TIMESTAMPTZ,
         attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
         created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
         PRIMARY KEY (tenant_id, project_id, export_id),
         UNIQUE (tenant_id, project_id, actor_id, idempotency_key),
         CHECK ((status = 'running') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
         CHECK ((status = 'succeeded') = (result IS NOT NULL)),
         CHECK ((status = 'failed') = (failure IS NOT NULL))
       )`,
      `CREATE INDEX artifact_export_job_pending_idx ON artifact_export_job (tenant_id, project_id, created_at)
         WHERE status IN ('queued', 'running')`,
    ],
  },
  {
    version: 44,
    name: "native_personal_review_history",
    statements: [
      `CREATE UNIQUE INDEX prototype_artifact_revision_review_source ON prototype_artifact_revision (project_id, artifact_id, revision_id)`,
      `CREATE TABLE native_user_review (
         tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, actor_id TEXT NOT NULL,
         review_id TEXT NOT NULL, artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL,
         source_content_hash TEXT NOT NULL CHECK (source_content_hash ~ '^[a-f0-9]{64}$'),
         kind TEXT NOT NULL CHECK (kind IN ('poster','scene')), actor_display_name TEXT NOT NULL,
         previous_review_id TEXT, decision TEXT NOT NULL CHECK (decision IN ('ready','needs_changes','withdrawn')),
         note TEXT NOT NULL CHECK (length(note) <= 2000), review_sequence BIGINT NOT NULL CHECK (review_sequence > 0),
         mutation_id TEXT NOT NULL, request_hash TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
         PRIMARY KEY (tenant_id, project_id, actor_id, review_id),
         UNIQUE (tenant_id, project_id, actor_id, mutation_id),
         UNIQUE (tenant_id, project_id, actor_id, artifact_id, revision_id, review_sequence),
         UNIQUE (tenant_id, project_id, actor_id, artifact_id, revision_id, review_id),
         FOREIGN KEY (project_id, artifact_id, revision_id) REFERENCES prototype_artifact_revision (project_id, artifact_id, revision_id),
         FOREIGN KEY (tenant_id, project_id, actor_id, artifact_id, revision_id, previous_review_id)
           REFERENCES native_user_review (tenant_id, project_id, actor_id, artifact_id, revision_id, review_id),
         CHECK ((review_sequence = 1) = (previous_review_id IS NULL)),
         CHECK (decision <> 'needs_changes' OR length(btrim(note)) > 0)
       )`,
    ],
  },
  {
    version: 45,
    name: "saved_app_personal_reviews",
    statements: [
      // Retain every existing decision, foreign key and replay identity.
      // Route-specific stores still restrict native and App source kinds.
      `ALTER TABLE native_user_review DROP CONSTRAINT native_user_review_kind_check`,
      `ALTER TABLE native_user_review ADD CONSTRAINT native_user_review_kind_check CHECK (kind IN ('poster','scene','html'))`,
    ],
  },
  {
    version: 46,
    name: "canvas_and_artifact_read_indexes",
    statements: [
      `CREATE INDEX IF NOT EXISTS prototype_artifact_project_id_active_idx
         ON prototype_artifact (project_id, artifact_id)
         WHERE deleted_at IS NULL`,
      `CREATE INDEX IF NOT EXISTS canvas_active_project_idx
         ON canvas (tenant_id, project_id, canvas_id)
         WHERE deleted_at IS NULL`,
      `CREATE INDEX IF NOT EXISTS canvas_generation_run_project_board_idx
         ON canvas_generation_run (tenant_id, project_id, board_id, status)`,
    ],
  },
  {
    version: 47,
    name: "hot_path_indexes_and_duplicate_cleanup",
    statements: [
      `CREATE INDEX IF NOT EXISTS workflow_run_claim_idx
         ON workflow_run (project_id, status, created_at, run_id)`,
      `CREATE INDEX IF NOT EXISTS outbox_event_project_seq_idx
         ON outbox_event (project_id, sequence)`,
      `CREATE INDEX IF NOT EXISTS outbox_event_correlation_seq_idx
         ON outbox_event (correlation_id, sequence)`,
      `CREATE INDEX IF NOT EXISTS project_webhook_delivery_pending_idx
         ON project_webhook_delivery (tenant_id, project_id, next_attempt_at)
         WHERE status = 'pending'`,
      `CREATE INDEX IF NOT EXISTS project_webhook_delivery_subscription_created_idx
         ON project_webhook_delivery (tenant_id, project_id, subscription_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS workflow_schedule_project_due_idx
         ON workflow_schedule (tenant_id, project_id, next_run_at, schedule_id)
         WHERE status = 'active'`,
      `CREATE INDEX IF NOT EXISTS candidate_apply_idempotency_transaction_idx
         ON candidate_apply_idempotency (applied_transaction_id)
         WHERE applied_transaction_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS artifact_export_job_active_actor_idx
         ON artifact_export_job (tenant_id, project_id, actor_id)
         WHERE status IN ('queued', 'running')`,
      `CREATE INDEX IF NOT EXISTS google_auth_session_tenant_expiry_idx
         ON google_auth_session (tenant_id, expires_at)`,
      `CREATE INDEX IF NOT EXISTS google_auth_login_attempt_tenant_expiry_idx
         ON google_auth_login_attempt (tenant_id, expires_at)`,
      `CREATE INDEX IF NOT EXISTS canvas_generation_run_activity_idx
         ON canvas_generation_run (tenant_id, project_id, board_id, lease_expires_at, updated_at DESC)`,
      `DROP INDEX IF EXISTS prototype_artifact_revision_review_source`,
    ],
  },
];

const MAX_MIGRATION_VERSION = MIGRATIONS.reduce(
  (max, migration) => (migration.version > max ? migration.version : max),
  0,
);

function checksumOf(migration: Migration): string {
  const hash = createHash("sha256");
  hash.update(`${migration.version}\n${migration.name}\n`);
  for (const statement of migration.statements) {
    hash.update(statement);
    hash.update("\n");
  }
  return hash.digest("hex");
}

async function ensureLedger(tx: SqlExecutor): Promise<void> {
  await tx.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER PRIMARY KEY,
       name TEXT NOT NULL,
       checksum TEXT NOT NULL,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
  );
}

export async function migratePostgresPersistence(client: SqlClient): Promise<void> {
  await client.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '10s'");
    await tx.query("SET LOCAL statement_timeout = '120s'");
    await tx.query("SELECT pg_advisory_xact_lock($1)", [4_812_665_001]);
    await ensureLedger(tx);

    const recorded = await tx.query(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version ASC",
    );
    const byVersion = new Map<number, { name: string; checksum: string }>();
    let maxRecordedVersion = 0;
    let maxRecordedName = "";
    for (const row of recorded.rows) {
      const version = Number(row.version);
      const name = String(row.name);
      byVersion.set(version, {
        name,
        checksum: String(row.checksum),
      });
      if (version > maxRecordedVersion) {
        maxRecordedVersion = version;
        maxRecordedName = name;
      }
    }

    if (maxRecordedVersion > MAX_MIGRATION_VERSION) {
      throw new PostgresMigrationError(
        `database schema version ${maxRecordedVersion} (${maxRecordedName}) is newer than this binary supports (max supported version ${MAX_MIGRATION_VERSION}); refusing to boot older binary against newer schema`,
        maxRecordedVersion,
        maxRecordedName,
      );
    }

    for (const migration of MIGRATIONS) {
      const checksum = checksumOf(migration);
      const existing = byVersion.get(migration.version);
      if (existing !== undefined) {
        if (existing.checksum !== checksum) {
          throw new PostgresMigrationError(
            `migration ${migration.version} (${migration.name}) checksum drift: ` +
              `ledger has a different definition than the current code`,
            migration.version,
            migration.name,
          );
        }
        continue;
      }
      for (const statement of migration.statements) {
        await tx.query(statement);
      }
      await tx.query(
        "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
        [migration.version, migration.name, checksum],
      );
    }
  });
}
