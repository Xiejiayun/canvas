import { randomUUID } from "node:crypto";
import { setImmediate as yieldImmediate } from "node:timers/promises";

import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { Pool, type PoolConfig } from "pg";

import {
  createPgSqlClient,
  migratePostgresPersistence,
  PostgresAgentLifecycleFacade,
  PostgresCandidateStore,
  PostgresPersistenceAdapter,
  type SqlClient,
} from "../src/index.js";
import { parseCreateCandidateSetInput } from "@societas/candidate-store";
import { ensureQueuedLifecycleTask } from "./fixtures.js";

const POSTGRES_IMAGE = "postgres:16.14-alpine3.24";
const ADMIN_DATABASE = "canvas_contract_admin";
const ADMIN_USERNAME = "canvas_contract_user";
const ADMIN_PASSWORD = "canvas_contract_password";
const IDENTIFIER_PATTERN = /^[a-z0-9_]+$/;

export interface TestDatabase {
  databaseName: string;
  pool: Pool;
  client: SqlClient;
  boardAdapter: PostgresPersistenceAdapter;
  candidateStore: PostgresCandidateStore;
  lifecycleFacade: PostgresAgentLifecycleFacade;
  createPool(max?: number): Pool;
}

class LifecycleSeededCandidateStore extends PostgresCandidateStore {
  readonly #lifecycle: PostgresAgentLifecycleFacade;

  constructor(client: SqlClient, lifecycle: PostgresAgentLifecycleFacade) {
    super(client);
    this.#lifecycle = lifecycle;
  }

  override async createCandidateSet(rawInput: unknown) {
    const input = parseCreateCandidateSetInput(rawInput);
    await ensureQueuedLifecycleTask(this.#lifecycle, input.taskId, input.creatorActorId);
    return super.createCandidateSet(input);
  }
}

export interface WithDatabaseOptions {
  migrate?: boolean;
}

function sanitizedCause(error: unknown): Error {
  const originalName = error instanceof Error ? error.name : "Error";
  let message = error instanceof Error ? error.message : String(error);
  const sensitiveValues = [
    process.env["DOCKER_HOST"],
    process.env["TESTCONTAINERS_HOST_OVERRIDE"],
    ADMIN_PASSWORD,
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  for (const sensitive of sensitiveValues) {
    message = message.split(sensitive).join("<redacted>");
  }
  message = message
    .replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/giu, "$1<redacted>@")
    .replace(/\b(password|token|secret)=([^\s]+)/giu, "$1=<redacted>")
    .replace(/\b(sk_(?:agent|machine)_)[a-z0-9_-]+\b/giu, "$1<redacted>");
  const cause = new Error(message);
  cause.name = originalName;
  return cause;
}

export function quoteDatabaseIdentifier(identifier: string): string {
  if (!IDENTIFIER_PATTERN.test(identifier)) {
    throw new Error("database identifier must match [a-z0-9_]+");
  }
  return `"${identifier}"`;
}

function databaseName(): string {
  const identifier = `canvas_contract_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
  quoteDatabaseIdentifier(identifier);
  return identifier;
}

export class Barrier {
  readonly #participants: number;
  #arrivals = 0;
  #release: (() => void) | undefined;
  readonly #released: Promise<void>;

  constructor(participants: number) {
    if (!Number.isSafeInteger(participants) || participants < 2) {
      throw new Error("barrier participants must be an integer >= 2");
    }
    this.#participants = participants;
    this.#released = new Promise<void>((resolve) => {
      this.#release = resolve;
    });
  }

  async wait(): Promise<void> {
    this.#arrivals += 1;
    if (this.#arrivals > this.#participants) {
      throw new Error("barrier received more participants than configured");
    }
    if (this.#arrivals === this.#participants) {
      this.#release?.();
    }
    await this.#released;
  }
}

export async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  diagnostic: () => string | Promise<string>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (await predicate()) return;
    await yieldImmediate();
  }
  throw new Error(`condition was not met before timeout: ${await diagnostic()}`);
}

export function sqlState(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export class PostgresContractHarness {
  #container: StartedPostgreSqlContainer | undefined;
  #adminPool: Pool | undefined;
  #adminClientClosures: Promise<void>[] = [];

  async start(): Promise<void> {
    try {
      this.#container = await new PostgreSqlContainer(POSTGRES_IMAGE)
        .withDatabase(ADMIN_DATABASE)
        .withUsername(ADMIN_USERNAME)
        .withPassword(ADMIN_PASSWORD)
        .start();
      this.#adminPool = new Pool({
        connectionString: this.#container.getConnectionUri(),
        max: 8,
      });
      this.#adminPool.on("connect", (client) => {
        this.#adminClientClosures.push(new Promise<void>((resolve) => { client.once("end", resolve); }));
      });
      await this.#adminPool.query("SELECT 1");
    } catch (error) {
      await this.stop();
      throw new Error(
        "PostgreSQL contract tests require a reachable Docker-compatible runtime; " +
          "start Docker Desktop or configure the runtime without exposing secret values",
        { cause: sanitizedCause(error) },
      );
    }
  }

  async stop(): Promise<void> {
    const adminPool = this.#adminPool;
    const container = this.#container;
    this.#adminPool = undefined;
    this.#container = undefined;
    await adminPool?.end();
    await Promise.all(this.#adminClientClosures);
    this.#adminClientClosures = [];
    await container?.stop();
  }

  async withDatabase<T>(
    action: (database: TestDatabase) => Promise<T>,
    options: WithDatabaseOptions = {},
  ): Promise<T> {
    const adminPool = this.#requireAdminPool();
    const name = databaseName();
    await adminPool.query(`CREATE DATABASE ${quoteDatabaseIdentifier(name)} TEMPLATE template0`);
    const pool = this.createPool(name, 12);
    const client = createPgSqlClient(pool);
    try {
      if (options.migrate !== false) {
        await migratePostgresPersistence(client);
      }
      const lifecycleFacade = new PostgresAgentLifecycleFacade(client);
      return await action({
        databaseName: name,
        pool,
        client,
        boardAdapter: new PostgresPersistenceAdapter(client),
        candidateStore: new LifecycleSeededCandidateStore(client, lifecycleFacade),
        lifecycleFacade,
        createPool: (max = 8) => this.createPool(name, max),
      });
    } finally {
      await pool.end();
      // pg-pool removes clients from its bookkeeping before their sockets close.
      // Wait for every pool in this database, including callers' secondary pools.
      await waitForCondition(
        async () => (await adminPool.query("SELECT COUNT(*)::int AS count FROM pg_stat_activity WHERE datname = $1", [name])).rows[0]?.count === 0,
        async () => `Test database connections did not close: ${JSON.stringify((await adminPool.query("SELECT pid, state FROM pg_stat_activity WHERE datname = $1", [name])).rows)}`,
      );
      await adminPool.query(`DROP DATABASE ${quoteDatabaseIdentifier(name)}`);
    }
  }

  createPool(database: string, max = 8): Pool {
    const container = this.#requireContainer();
    const connection = new URL(container.getConnectionUri());
    connection.pathname = `/${database}`;
    const config: PoolConfig = { connectionString: connection.toString(), max };
    return new Pool(config);
  }

  #requireContainer(): StartedPostgreSqlContainer {
    if (this.#container === undefined) {
      throw new Error("PostgreSQL contract harness has not been started");
    }
    return this.#container;
  }

  #requireAdminPool(): Pool {
    if (this.#adminPool === undefined) {
      throw new Error("PostgreSQL contract harness has not been started");
    }
    return this.#adminPool;
  }
}
