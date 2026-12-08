import assert from "node:assert/strict";
import { test } from "node:test";

import {
  migratePostgresPersistence,
  PostgresMigrationError,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";

function empty(): SqlResult {
  return { rows: [], rowCount: 0 };
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

test("migration acquires the advisory lock before creating the ledger", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);

  const lockIndex = queries.findIndex((query) =>
    query.startsWith("SELECT pg_advisory_xact_lock"),
  );
  const ledgerIndex = queries.findIndex((query) =>
    query.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations"),
  );
  assert.notEqual(lockIndex, -1);
  assert.notEqual(ledgerIndex, -1);
  assert.ok(lockIndex < ledgerIndex, JSON.stringify(queries));
});

test("the candidate_apply_idempotency table enforces the applied/conflict result invariant", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);

  const create = queries.find((query) =>
    query.startsWith("CREATE TABLE candidate_apply_idempotency"),
  );
  assert.ok(create, JSON.stringify(queries));
  assert.match(create, /candidate_apply_idempotency_result_check/);
  assert.match(create, /result->>'status'/);
  assert.match(create, /applied_transaction_id = result->>'transactionId'/);
});

test("v6 creates lifecycle tables before orphan preflight and the candidate task FK", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const task = queries.findIndex((query) => query.startsWith("CREATE TABLE agent_task"));
  const attempt = queries.findIndex((query) => query.startsWith("CREATE TABLE agent_attempt"));
  const preflight = queries.findIndex((query) => query.startsWith("DO $$"));
  const candidateFk = queries.findIndex((query) =>
    query.startsWith("ALTER TABLE candidate_set ADD CONSTRAINT candidate_set_task_fkey"),
  );
  assert.ok(task >= 0 && attempt > task && preflight > attempt && candidateFk > preflight);
  assert.match(queries[attempt] ?? "", /agent_attempt_lease_version_check/);
  assert.match(queries[attempt] ?? "", /agent_attempt_status_shape_check/);
  assert.match(queries[task] ?? "", /agent_task_payload_projection_check/);
});

test("v7 creates prototype artifact and revision tables with closed status checks", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const artifact = queries.find((query) => query.startsWith("CREATE TABLE prototype_artifact ("));
  const revision = queries.find((query) => query.startsWith("CREATE TABLE prototype_artifact_revision ("));
  assert.ok(artifact, JSON.stringify(queries));
  assert.ok(revision, JSON.stringify(queries));
  assert.match(artifact, /prototype_artifact_kind_check/);
  assert.match(revision, /prototype_artifact_revision_status_check/);
  assert.match(revision, /prototype_artifact_revision_number_key/);
});

test("v8 creates immutable heads, cross-draft-safe revisions, and canonical blobs", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const head = queries.find((query) => query.startsWith("CREATE TABLE solution_branch_head ("));
  const draft = queries.find((query) => query.startsWith("CREATE TABLE draft_change_set ("));
  const revision = queries.find((query) => query.startsWith("CREATE TABLE draft_candidate_revision ("));
  const descriptor = queries.find((query) => query.startsWith("CREATE TABLE content_blob_descriptor ("));
  const idempotency = queries.find((query) => query.startsWith("CREATE TABLE change_set_apply_idempotency ("));

  assert.ok(head, JSON.stringify(queries));
  assert.ok(draft, JSON.stringify(queries));
  assert.ok(revision, JSON.stringify(queries));
  assert.ok(descriptor, JSON.stringify(queries));
  assert.ok(idempotency, JSON.stringify(queries));
  assert.match(head, /solution_branch_head_parent_fkey/);
  assert.match(head, /UNIQUE \(project_id, branch_id, sequence\)/);
  assert.match(revision, /FOREIGN KEY \(draft_change_set_id, parent_revision_id\)/);
  assert.match(descriptor, /REFERENCES content_blob .* ON DELETE CASCADE/);
  assert.match(idempotency, /PRIMARY KEY \(project_id, actor_id, idempotency_key\)/);
});

test("v9 creates immutable workflow revisions with a deferred CAS head", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const head = queries.find((query) => query.startsWith("CREATE TABLE workflow_graph ("));
  const revision = queries.find((query) => query.startsWith("CREATE TABLE workflow_graph_revision ("));
  const headFk = queries.find((query) => query.startsWith("ALTER TABLE workflow_graph ADD CONSTRAINT workflow_graph_current_revision_fkey"));
  const idempotency = queries.find((query) => query.startsWith("CREATE TABLE workflow_graph_save_idempotency ("));
  assert.ok(head, JSON.stringify(queries));
  assert.ok(revision, JSON.stringify(queries));
  assert.ok(headFk, JSON.stringify(queries));
  assert.ok(idempotency, JSON.stringify(queries));
  assert.match(revision, /workflow_graph_revision_projection_check/);
  assert.match(headFk, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(idempotency, /PRIMARY KEY \(project_id, actor_id, graph_id, idempotency_key\)/);
});

test("v10 creates reconstructable workflow runs and an immutable event log", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const run = queries.find((query) => query.startsWith("CREATE TABLE workflow_run ("));
  const event = queries.find((query) => query.startsWith("CREATE TABLE workflow_run_event ("));
  const start = queries.find((query) => query.startsWith("CREATE TABLE workflow_run_start_idempotency ("));
  assert.ok(run, JSON.stringify(queries));
  assert.ok(event, JSON.stringify(queries));
  assert.ok(start, JSON.stringify(queries));
  assert.match(run, /workflow_run_graph_revision_fkey/);
  assert.match(run, /snapshot->'run' = document/);
  assert.match(event, /UNIQUE \(project_id, run_id, event_id\)/);
  assert.match(start, /PRIMARY KEY \(project_id, actor_id, idempotency_key\)/);
});

test("v11 fences workflow execution with a versioned renewable lease", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const lease = queries.find(
    (query) => query.startsWith("CREATE TABLE workflow_run_execution_lease ("),
  );
  assert.ok(lease, JSON.stringify(queries));
  assert.match(lease, /lease_version BIGINT NOT NULL CHECK \(lease_version >= 1\)/);
  assert.match(lease, /workflow_run_execution_lease_run_fkey/);
  assert.match(lease, /released_at TIMESTAMPTZ/);
});

test("v12 persists immutable Agent plans behind versioned observable snapshots", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const run = queries.find((query) => query.startsWith("CREATE TABLE agent_orchestration_run ("));
  const observation = queries.find((query) => query.startsWith("CREATE TABLE agent_orchestration_observation_revision ("));
  const headFk = queries.find((query) => query.startsWith("ALTER TABLE agent_orchestration_run ADD CONSTRAINT agent_orchestration_run_current_observation_fkey"));
  const idempotency = queries.find((query) => query.startsWith("CREATE TABLE agent_orchestration_save_idempotency ("));
  assert.ok(run, JSON.stringify(queries));
  assert.ok(observation, JSON.stringify(queries));
  assert.ok(headFk, JSON.stringify(queries));
  assert.ok(idempotency, JSON.stringify(queries));
  assert.match(run, /task_id TEXT NOT NULL REFERENCES agent_task/);
  assert.match(observation, /agent_orchestration_observation_document_check/);
  assert.match(headFk, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(idempotency, /PRIMARY KEY \(project_id, actor_id, run_id, idempotency_key\)/);
});

test("v13 persists immutable Project context behind a deferred CAS head", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);
  const head = queries.find((query) => query.startsWith("CREATE TABLE project_context_head ("));
  const revision = queries.find((query) => query.startsWith("CREATE TABLE project_context_revision ("));
  const headFk = queries.find((query) => query.startsWith("ALTER TABLE project_context_head ADD CONSTRAINT project_context_head_current_revision_fkey"));
  const idempotency = queries.find((query) => query.startsWith("CREATE TABLE project_context_save_idempotency ("));
  assert.ok(head, JSON.stringify(queries));
  assert.ok(revision, JSON.stringify(queries));
  assert.ok(headFk, JSON.stringify(queries));
  assert.ok(idempotency, JSON.stringify(queries));
  assert.match(head, /UNIQUE \(project_id, current_revision_id, current_revision_number\)/);
  assert.match(revision, /UNIQUE \(project_id, revision_number\)/);
  assert.match(revision, /project_context_revision_parent_fkey/);
  assert.match(revision, /project_context_revision_document_check/);
  assert.match(headFk, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(idempotency, /PRIMARY KEY \(project_id, actor_id, idempotency_key\)/);
});

test("v14 persists workflow decisions and cross-model Prototype lineage", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) { queries.push(normalize(text)); return empty(); },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> { return action(executor); },
  };

  await migratePostgresPersistence(client);
  const variant = queries.find((query) => query.startsWith("ALTER TABLE prototype_artifact_revision ADD COLUMN variant_lineage"));
  const branchIndex = queries.find((query) => query.startsWith("CREATE UNIQUE INDEX workflow_run_branch_id_key"));
  const decisions = queries.find((query) => query.startsWith("CREATE TABLE workflow_branch_decision ("));
  assert.ok(variant, JSON.stringify(queries));
  assert.ok(branchIndex, JSON.stringify(queries));
  assert.ok(decisions, JSON.stringify(queries));
  assert.match(variant, /prototype_artifact_revision_variant_check/);
  assert.match(branchIndex, /document->'branch'/);
  assert.match(decisions, /CHECK \(decision IN \('promoted', 'discarded'\)\)/);
  assert.match(decisions, /workflow_branch_decision_run_fkey/);
});

test("v15 indexes durable workflow branch-family recovery without rewriting v14", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) { queries.push(normalize(text)); return empty(); },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> { return action(executor); },
  };

  await migratePostgresPersistence(client);
  const branchBaseIndex = queries.find((query) => query.startsWith("CREATE INDEX workflow_run_branch_base_idx"));
  assert.ok(branchBaseIndex, JSON.stringify(queries));
  assert.match(branchBaseIndex, /\(document->'branch'\)->>'baseRunId'/);
});

test("v16 binds searchable ResearchSource heads to exact source blobs", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) { queries.push(normalize(text)); return empty(); },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> { return action(executor); },
  };

  await migratePostgresPersistence(client);
  const source = queries.find((query) => query.startsWith("CREATE TABLE research_source ("));
  const revision = queries.find((query) => query.startsWith("CREATE TABLE research_source_revision ("));
  const head = queries.find((query) => query.startsWith("ALTER TABLE research_source ADD CONSTRAINT research_source_current_revision_fkey"));
  const search = queries.find((query) => query.startsWith("CREATE INDEX research_source_revision_search_idx"));
  assert.ok(source, JSON.stringify(queries));
  assert.ok(revision, JSON.stringify(queries));
  assert.ok(head, JSON.stringify(queries));
  assert.ok(search, JSON.stringify(queries));
  assert.match(revision, /research_source_revision_blob_fkey/);
  assert.match(head, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(search, /USING GIN \(search_vector\)/);
});

test("v17 adds closed UTF-8 File metadata without rewriting v16", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) { queries.push(normalize(text)); return empty(); },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> { return action(executor); },
  };

  await migratePostgresPersistence(client);
  const source = queries.find((query) => query.startsWith("ALTER TABLE research_source DROP CONSTRAINT research_source_kind_check"));
  const revision = queries.find((query) => query.startsWith("ALTER TABLE research_source_revision ADD COLUMN file_name TEXT"));
  assert.ok(source, JSON.stringify(queries));
  assert.ok(revision, JSON.stringify(queries));
  assert.match(source, /kind IN \('note', 'file'\)/);
  assert.match(revision, /research_source_revision_content_check/);
  assert.match(revision, /text\/markdown/);
  assert.match(revision, /application\/json/);
});

test("v18 adds closed Web Page provenance without rewriting v17", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) { queries.push(normalize(text)); return empty(); },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> { return action(executor); },
  };

  await migratePostgresPersistence(client);
  const source = queries.find((query) => query.startsWith("ALTER TABLE research_source DROP CONSTRAINT research_source_kind_check") && query.includes("web_page"));
  const revision = queries.find((query) => query.startsWith("ALTER TABLE research_source_revision ADD COLUMN requested_url TEXT"));
  assert.ok(source, JSON.stringify(queries));
  assert.ok(revision, JSON.stringify(queries));
  assert.match(revision, /ADD COLUMN resolved_url TEXT/);
  assert.match(revision, /ADD COLUMN retrieved_at TIMESTAMPTZ/);
  assert.match(revision, /text\/html;charset=utf-8/);
});

test("v19 adds closed YouTube transcript provenance without rewriting v18", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = { async query(text) { queries.push(normalize(text)); return empty(); } };
  const client: SqlClient = { ...executor, async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> { return action(executor); } };
  await migratePostgresPersistence(client);
  const revision = queries.find((query) => query.startsWith("ALTER TABLE research_source_revision ADD COLUMN video_id TEXT"));
  assert.ok(revision, JSON.stringify(queries));
  assert.match(revision, /transcript_kind IN \('manual', 'automatic'\)/);
  assert.match(revision, /youtube_transcript/);
});

test("v20 binds immutable Folder members to exact ResearchSource revisions", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);
  assert.ok(queries.some((query) => query.startsWith("CREATE TABLE research_folder (")));
  const members = queries.find((query) => query.startsWith("CREATE TABLE research_folder_member ("));
  assert.ok(members);
  assert.match(members, /source_id, source_revision_id/);
});

test("v21 persists Folder Synthesis provenance and per-member processing evidence", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);
  const revision = queries.find((query) => query.startsWith("ALTER TABLE research_source_revision ADD COLUMN folder_id"));
  assert.ok(revision);
  assert.match(revision, /folder_synthesis/);
  const members = queries.find((query) => query.startsWith("CREATE TABLE research_folder_synthesis_member ("));
  assert.ok(members);
  assert.match(members, /processed_characters/);
  assert.match(members, /truncated = \(processed_characters < input_characters\)/);
});

test("v22 persists Google identities, one-time login attempts, and revocable sessions", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);
  const identity = queries.find((query) => query.startsWith("CREATE TABLE google_auth_identity ("));
  const attempt = queries.find((query) => query.startsWith("CREATE TABLE google_auth_login_attempt ("));
  const session = queries.find((query) => query.startsWith("CREATE TABLE google_auth_session ("));
  assert.ok(identity);
  assert.ok(attempt);
  assert.ok(session);
  assert.match(identity, /UNIQUE \(tenant_id, google_subject\)/);
  assert.match(identity, /UNIQUE \(tenant_id, normalized_email\)/);
  assert.match(attempt, /expires_at > created_at/);
  assert.match(session, /REFERENCES google_auth_identity/);
});

test("v23 persists immutable Image revisions, content blobs, lineage, and idempotency", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);
  const artifact = queries.find((query) => query.startsWith("CREATE TABLE image_artifact ("));
  const revision = queries.find((query) => query.startsWith("CREATE TABLE image_artifact_revision ("));
  const idempotency = queries.find((query) => query.startsWith("CREATE TABLE image_artifact_write_idempotency ("));
  assert.ok(artifact);
  assert.ok(revision);
  assert.ok(idempotency);
  assert.match(revision, /UNIQUE \(project_id, artifact_id, revision_id\)/);
  assert.match(revision, /REFERENCES image_artifact_revision \(project_id, artifact_id, revision_id\)/);
  assert.match(revision, /REFERENCES content_blob \(project_id, content_hash, blob_class\)/);
  assert.match(idempotency, /PRIMARY KEY \(project_id, actor_id, idempotency_key\)/);
});

test("v24 records same-artifact Restore provenance", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);
  const column = queries.find((query) => query.startsWith("ALTER TABLE prototype_artifact_revision ADD COLUMN restored_from_revision_id"));
  const constraint = queries.find((query) => query.includes("prototype_artifact_revision_restore_fkey"));
  assert.ok(column);
  assert.ok(constraint);
  assert.match(constraint, /UNIQUE \(project_id, artifact_id, revision_id\)/);
  assert.match(constraint, /FOREIGN KEY \(project_id, artifact_id, restored_from_revision_id\)/);
});

test("v25 persists closed Project membership roles and scoped lookup indexes", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);
  const membership = queries.find((query) => query.startsWith("CREATE TABLE project_membership ("));
  const roleIndex = queries.find((query) => query.startsWith("CREATE INDEX project_membership_project_role_idx"));
  const actorIndex = queries.find((query) => query.startsWith("CREATE INDEX project_membership_actor_idx"));
  assert.ok(membership);
  assert.ok(roleIndex);
  assert.ok(actorIndex);
  assert.match(membership, /PRIMARY KEY \(tenant_id, project_id, actor_id\)/);
  assert.match(membership, /role IN \('owner', 'editor', 'commenter', 'viewer'\)/);
  assert.match(membership, /normalized_email = lower\(btrim\(email\)\)/);
});

test("v26 persists access-request lifecycle and idempotent membership changes", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);

  const request = queries.find((query) => query.startsWith("CREATE TABLE project_access_request ("));
  const pendingIndex = queries.find((query) => query.startsWith("CREATE UNIQUE INDEX project_access_request_one_pending_idx"));
  const createReplay = queries.find((query) => query.startsWith("CREATE TABLE project_access_request_create_idempotency ("));
  const resolveReplay = queries.find((query) => query.startsWith("CREATE TABLE project_access_request_resolve_idempotency ("));
  const membershipReplay = queries.find((query) => query.startsWith("CREATE TABLE project_membership_change_idempotency ("));

  assert.ok(request);
  assert.ok(pendingIndex);
  assert.ok(createReplay);
  assert.ok(resolveReplay);
  assert.ok(membershipReplay);
  assert.match(request, /requested_role IN \('editor', 'commenter', 'viewer'\)/);
  assert.match(request, /status IN \('pending', 'approved', 'denied'\)/);
  assert.match(request, /project_access_request_resolution_check/);
  assert.match(pendingIndex, /WHERE status = 'pending'/);
  assert.match(createReplay, /REFERENCES project_access_request/);
  assert.match(resolveReplay, /REFERENCES project_access_request/);
  assert.match(membershipReplay, /jsonb_typeof\(result\) = 'object'/);
});

test("v27 persists durable anchored comment threads, messages, idempotency, and activity", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);

  const thread = queries.find((query) => query.startsWith("CREATE TABLE canvas_comment_thread ("));
  const message = queries.find((query) => query.startsWith("CREATE TABLE canvas_comment_message ("));
  const replay = queries.find((query) => query.startsWith("CREATE TABLE canvas_comment_write_idempotency ("));
  const activity = queries.find((query) => query.startsWith("CREATE TABLE canvas_comment_activity ("));
  const elementIndex = queries.find((query) => query.startsWith("CREATE INDEX canvas_comment_thread_element_idx"));

  assert.ok(thread);
  assert.ok(message);
  assert.ok(replay);
  assert.ok(activity);
  assert.ok(elementIndex);
  assert.match(thread, /anchor_kind IN \('element', 'coordinate'\)/);
  assert.match(thread, /orphaned = FALSE OR \(anchor_kind = 'element' AND status = 'resolved'\)/);
  assert.match(message, /length\(btrim\(body\)\) BETWEEN 1 AND 4000/);
  assert.match(replay, /operation IN \('create_thread', 'reply', 'change_status'\)/);
  assert.match(activity, /'thread_orphaned'/);
});

test("v28 persists revision-pinned Project-member share links with bounded expiry and replay", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);

  const links = queries.find((query) => query.startsWith("CREATE TABLE project_share_link ("));
  const replay = queries.find((query) => query.startsWith("CREATE TABLE project_share_link_write_idempotency ("));
  const expiry = queries.find((query) => query.startsWith("CREATE INDEX project_share_link_expiry_idx"));

  assert.ok(links);
  assert.ok(replay);
  assert.ok(expiry);
  assert.match(links, /target_kind IN \('artifact_revision', 'board_snapshot'\)/);
  assert.match(links, /audience = 'project_members'/);
  assert.match(links, /expires_at <= created_at \+ INTERVAL '90 days'/);
  assert.match(links, /REFERENCES prototype_artifact_revision/);
  assert.match(links, /REFERENCES board_snapshot/);
  assert.match(replay, /operation IN \('create', 'revoke'\)/);
});

test("v29 persists hashed scoped Project API tokens with bounded lifetime and revocation", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);

  const tokens = queries.find((query) => query.startsWith("CREATE TABLE project_api_token ("));
  const expiry = queries.find((query) => query.startsWith("CREATE INDEX project_api_token_active_expiry_idx"));

  assert.ok(tokens);
  assert.ok(expiry);
  assert.match(tokens, /token_hash ~ '\^sha256:\[0-9a-f\]\{64\}\$'/);
  assert.match(tokens, /scope IN \('read', 'write'\)/);
  assert.match(tokens, /expires_at <= created_at \+ INTERVAL '365 days'/);
  assert.match(tokens, /ON DELETE CASCADE/);
});

test("v30 persists webhook subscriptions, unique deliveries, leases, and append-only attempts", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);

  const subscription = queries.find((query) => query.startsWith("CREATE TABLE project_webhook_subscription ("));
  const delivery = queries.find((query) => query.startsWith("CREATE TABLE project_webhook_delivery ("));
  const attempt = queries.find((query) => query.startsWith("CREATE TABLE project_webhook_delivery_attempt ("));
  const due = queries.find((query) => query.startsWith("CREATE INDEX project_webhook_delivery_due_idx"));
  assert.ok(subscription);
  assert.ok(delivery);
  assert.ok(attempt);
  assert.ok(due);
  assert.match(subscription, /status IN \('active', 'disabled'\)/);
  assert.match(delivery, /UNIQUE \(tenant_id, project_id, subscription_id, event_id\)/);
  assert.match(delivery, /attempt_count BETWEEN 0 AND 8/);
  assert.match(attempt, /outcome IN \('delivered', 'retrying', 'failed'\)/);
  assert.match(due, /WHERE status IN \('pending', 'retrying'\)/);
});

test("v31 persists recurring Workflow schedules, fenced occurrences, and trigger history", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };
  await migratePostgresPersistence(client);

  const schedule = queries.find((query) => query.startsWith("CREATE TABLE workflow_schedule ("));
  const replay = queries.find((query) => query.startsWith("CREATE TABLE workflow_schedule_create_idempotency ("));
  const trigger = queries.find((query) => query.startsWith("CREATE TABLE workflow_schedule_trigger ("));
  const due = queries.find((query) => query.startsWith("CREATE INDEX workflow_schedule_due_idx"));
  assert.ok(schedule);
  assert.ok(replay);
  assert.ok(trigger);
  assert.ok(due);
  assert.match(schedule, /status IN \('active', 'paused'\)/);
  assert.match(schedule, /lease_token IS NULL AND lease_until IS NULL/);
  assert.match(replay, /PRIMARY KEY \(tenant_id, project_id, actor_id, idempotency_key\)/);
  assert.match(trigger, /UNIQUE \(tenant_id, project_id, schedule_id, scheduled_for\)/);
  assert.match(trigger, /status IN \('run_created', 'failed'\)/);
  assert.match(due, /WHERE status = 'active'/);
});

test("migration sets lock_timeout and statement_timeout inside the migration transaction", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);

  const lockTimeoutIdx = queries.indexOf("SET LOCAL lock_timeout = '10s'");
  const statementTimeoutIdx = queries.indexOf("SET LOCAL statement_timeout = '120s'");
  const advisoryLockIdx = queries.findIndex((q) => q.startsWith("SELECT pg_advisory_xact_lock"));
  assert.notEqual(lockTimeoutIdx, -1, JSON.stringify(queries.slice(0, 10)));
  assert.notEqual(statementTimeoutIdx, -1, JSON.stringify(queries.slice(0, 10)));
  assert.ok(lockTimeoutIdx < advisoryLockIdx);
  assert.ok(statementTimeoutIdx < advisoryLockIdx);
});

test("v47 creates missing hot-path indexes and drops duplicate review source index", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);

  assert.ok(queries.some((q) => q.includes("ON workflow_run (project_id, status, created_at, run_id)")));
  assert.ok(queries.some((q) => q.includes("ON outbox_event (project_id, sequence)")));
  assert.ok(queries.some((q) => q.includes("ON outbox_event (correlation_id, sequence)")));
  assert.ok(queries.some((q) => q.includes("ON project_webhook_delivery (tenant_id, project_id, next_attempt_at)") && q.includes("WHERE status = 'pending'")));
  assert.ok(queries.some((q) => q.includes("ON project_webhook_delivery (tenant_id, project_id, subscription_id, created_at DESC)")));
  assert.ok(queries.some((q) => q.includes("ON workflow_schedule (tenant_id, project_id, next_run_at, schedule_id)") && q.includes("WHERE status = 'active'")));
  assert.ok(queries.some((q) => q.includes("ON candidate_apply_idempotency (applied_transaction_id)")));
  assert.ok(queries.some((q) => q.includes("ON artifact_export_job (tenant_id, project_id, actor_id)") && q.includes("WHERE status IN ('queued', 'running')")));
  assert.ok(queries.some((q) => q.includes("ON google_auth_session (tenant_id, expires_at)")));
  assert.ok(queries.some((q) => q.includes("ON google_auth_login_attempt (tenant_id, expires_at)")));
  assert.ok(queries.some((q) => q.includes("ON canvas_generation_run (tenant_id, project_id, board_id, lease_expires_at, updated_at DESC)")));
  assert.ok(queries.some((q) => q === "DROP INDEX IF EXISTS prototype_artifact_revision_review_source"));
});

test("migration fails closed when schema_migrations contains a newer version than the binary supports", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      const normalized = normalize(text);
      queries.push(normalized);
      if (normalized.startsWith("SELECT version, name, checksum FROM schema_migrations")) {
        return {
          rowCount: 1,
          rows: [{ version: 999, name: "future_schema_change", checksum: "abc" }],
        };
      }
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await assert.rejects(migratePostgresPersistence(client), (error: unknown) => {
    assert.ok(error instanceof PostgresMigrationError);
    assert.equal(error.version, 999);
    assert.equal(error.migrationName, "future_schema_change");
    assert.match(error.message, /newer than this binary supports/i);
    return true;
  });
  assert.ok(
    !queries.some(
      (q) =>
        (q.startsWith("CREATE TABLE ") && !q.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations"))
        || q.startsWith("CREATE INDEX")
        || q.startsWith("CREATE UNIQUE INDEX")
        || q.startsWith("ALTER TABLE")
        || q.startsWith("INSERT INTO schema_migrations"),
    ),
    "must not apply any migration DDL or ledger writes when schema is ahead of binary",
  );
});
