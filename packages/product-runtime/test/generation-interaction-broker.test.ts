import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { GenerationInteractionBroker } from "../src/generation-interaction-broker.js";

test("queued provider waits for its requester's question and permission before creating a candidate", async () => {
  const broker = new GenerationInteractionBroker();
  const scope = broker.createTaskScope({ actorId: "actor-a", taskId: "task-a" });
  let candidate: string | undefined;
  const work = (async () => {
    const answer = await scope.onInteraction({ kind: "question", question: "Which label?", choices: ["Approved", "Draft"], allowFreeform: false });
    const decision = await scope.onInteraction({ kind: "permission", toolName: "edit", description: "Apply the selected label" });
    scope.signal.throwIfAborted();
    if (answer.kind === "answer" && decision.kind === "permission" && decision.approved) candidate = answer.answer;
  })();
  try {
    const question = broker.pending("actor-a", "task-a")[0]!;
    assert.equal(candidate, undefined);
    assert.deepEqual(broker.pending("actor-b", "task-a"), []);
    assert.deepEqual(broker.pending("actor-a", "another-task"), []);
    assert.equal(broker.respond("actor-b", question.id, { kind: "answer", answer: "Approved", wasFreeform: false }), "unavailable");
    broker.respond("actor-a", question.id, { kind: "answer", answer: "Approved", wasFreeform: false });
    await setImmediate();
    const permission = broker.pending("actor-a", "task-a")[0]!;
    assert.equal(permission.kind, "permission"); assert.equal(candidate, undefined);
    broker.respond("actor-a", permission.id, { kind: "permission", approved: true });
    await work; assert.equal(candidate, "Approved");
    assert.equal(broker.respond("actor-a", question.id, { kind: "answer", answer: "Draft", wasFreeform: false }), "unavailable");
  } finally { scope.close(); await work.catch(() => {}); broker.close(); }
});

test("cancellation aborts the running provider and rejects every stale dialog without cross-user cancellation", async () => {
  const broker = new GenerationInteractionBroker();
  const scope = broker.createTaskScope({ actorId: "actor-a", taskId: "task-a" });
  const pending = scope.onInteraction({ kind: "question", question: "Continue?" });
  const rejected = assert.rejects(pending, /no longer active/u);
  const question = broker.pending("actor-a", "task-a")[0]!;
  assert.equal(broker.cancelTask("actor-b", "task-a"), false); assert.equal(scope.signal.aborted, false);
  assert.equal(broker.cancelTask("actor-a", "task-a"), true); assert.equal(scope.signal.aborted, true);
  await rejected;
  assert.deepEqual(broker.pending("actor-a", "task-a"), []);
  assert.equal(broker.respond("actor-a", question.id, { kind: "answer", answer: "Late", wasFreeform: true }), "unavailable");
  broker.close();
});

test("retry supersedes old dialogs, and an old scope cannot close the replacement", async () => {
  const broker = new GenerationInteractionBroker();
  const first = broker.createTaskScope({ actorId: "actor", taskId: "task" });
  const old = first.onInteraction({ kind: "question", question: "Old attempt" });
  const rejected = assert.rejects(old, /no longer active/u);
  const oldId = broker.pending("actor", "task")[0]!.id;
  const replacement = broker.createTaskScope({ actorId: "actor", taskId: "task" });
  await rejected;
  const answer = replacement.onInteraction({ kind: "question", question: "Retry question" });
  first.close();
  assert.equal(replacement.signal.aborted, false);
  assert.equal(broker.respond("actor", oldId, { kind: "answer", answer: "Old", wasFreeform: true }), "unavailable");
  const current = broker.pending("actor", "task")[0]!;
  broker.respond("actor", current.id, { kind: "answer", answer: "New", wasFreeform: true });
  assert.deepEqual(await answer, { kind: "answer", answer: "New", wasFreeform: true });
  replacement.close(); broker.close();
});

test("expiry and server shutdown abort task scopes; a restarted broker rejects old replies", async () => {
  const broker = new GenerationInteractionBroker();
  const expired = broker.createTaskScope({ actorId: "actor", taskId: "expired", expiresAt: Date.now() + 20 });
  await assert.rejects(expired.onInteraction({ kind: "question", question: "Time limited" }), /active|expired/u);
  assert.equal(expired.signal.aborted, true);
  const active = broker.createTaskScope({ actorId: "actor", taskId: "active" });
  const pending = active.onInteraction({ kind: "question", question: "Before restart" });
  const rejected = assert.rejects(pending, /no longer active/u);
  const id = broker.pending("actor", "active")[0]!.id;
  broker.close(); await rejected; assert.equal(active.signal.aborted, true);
  assert.equal(new GenerationInteractionBroker().respond("actor", id, { kind: "answer", answer: "Stale", wasFreeform: true }), "unavailable");
});
