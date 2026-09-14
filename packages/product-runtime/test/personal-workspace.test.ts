import assert from "node:assert/strict";
import { test } from "node:test";

import type { SqlClient } from "@societas/persistence-postgres";

import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import { PersonalWorkspaceDirectory } from "../src/personal-workspace.js";

test("personal workspace provisioning rejects non-Google principals before accessing persistence", async () => {
  const sql: SqlClient = {
    async query() { throw new Error("Persistence must not be accessed"); },
    async transaction() { throw new Error("Persistence must not be accessed"); },
  };
  const directory = new PersonalWorkspaceDirectory(sql, {
    tenantId: "tenant-1",
    projectId: "legacy-project",
    boardId: "legacy-board",
    workspaceOwnerEmails: ["owner@example.com"],
  }, async () => { throw new Error("Workspace must not be provisioned"); });
  for (const authMethod of ["api_token", "service", "development"] as const) {
    const identity: ProductRequestIdentity = {
      actorId: "owner",
      email: "owner@example.com",
      displayName: "Owner",
      authMethod,
    };
    await assert.rejects(directory.home(identity), /verified Google identity is required/);
  }
});
