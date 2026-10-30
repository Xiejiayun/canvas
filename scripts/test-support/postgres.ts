import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const requirePersistence = createRequire(new URL("../../packages/persistence-postgres/package.json", import.meta.url));
const POSTGRES_IMAGE = "postgres:16.14-alpine3.24";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1"]);

export interface TestPostgres {
  getConnectionUri(): string;
  stop(): Promise<void>;
}

/** Container bootstrap options. External mode always uses a unique database and
 * the admin URL's existing credentials; it never creates or changes server roles. */
export interface TestPostgresOptions {
  database?: string;
  username?: string;
  password?: string;
}

export interface TestPostgresAdminClient {
  connect(): Promise<void>;
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

export type TestPostgresAdminFactory = (connectionString: string) => TestPostgresAdminClient;

export function parseTestPostgresAdminUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("CANVAS_TEST_POSTGRES_ADMIN_URL must be a PostgreSQL loopback URL for the postgres maintenance database."); }
  // Query parameters can override pg's host/database options, so none are allowed.
  if ((url.protocol !== "postgres:" && url.protocol !== "postgresql:")
    || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) || url.pathname !== "/postgres"
    || url.search !== "" || url.hash !== "") {
    throw new Error("CANVAS_TEST_POSTGRES_ADMIN_URL must use loopback, the postgres maintenance database, and no query or fragment.");
  }
  return url;
}

function createAdminClient(connectionString: string): TestPostgresAdminClient {
  const { Client } = requirePersistence("pg") as {
    Client: new (options: { connectionString: string; connectionTimeoutMillis: number; application_name: string }) => TestPostgresAdminClient;
  };
  return new Client({ connectionString, connectionTimeoutMillis: 10_000, application_name: "canvas-test-admin" });
}

async function withAdmin<T>(url: string, factory: TestPostgresAdminFactory, action: (client: TestPostgresAdminClient) => Promise<T>): Promise<T> {
  const client = factory(url);
  try {
    await client.connect();
    // inet::text includes a CIDR suffix on some server builds; host() returns
    // the actual address consistently for both IPv4 and IPv6.
    const { rows } = await client.query("SELECT current_database() AS database, host(inet_server_addr()) AS address");
    if (rows[0]?.database !== "postgres" || !LOOPBACK_ADDRESSES.has(String(rows[0]?.address))) {
      throw new Error("Test PostgreSQL connection did not reach a loopback postgres maintenance database.");
    }
    return await action(client);
  } finally {
    await client.end();
  }
}

/** Factory injection is only for unit-testing the destructive cleanup boundary.
 * Contract and browser tests call startTestPostgres and always use a real server. */
export async function startLocalTestPostgres(adminUrl: string, factory: TestPostgresAdminFactory = createAdminClient): Promise<TestPostgres> {
  const admin = parseTestPostgresAdminUrl(adminUrl);
  const name = `canvas_test_${randomUUID().replaceAll("-", "")}`;
  // Only this generated identifier is ever interpolated into DDL.
  if (!/^canvas_test_[a-f0-9]{32}$/u.test(name)) throw new Error("Invalid generated test database identifier.");
  const identifier = `"${name}"`;
  let created = false;
  let oid: number | undefined;
  const dropOwnedDatabase = async () => withAdmin(admin.toString(), factory, async (client) => {
    const { rows } = await client.query("SELECT oid FROM pg_database WHERE datname = $1", [name]);
    if (rows.length === 0) return;
    if (oid !== undefined && rows[0]?.oid !== oid) {
      throw new Error("Refusing to delete a replacement database with a different OID.");
    }
    // FORCE only terminates connections to this invocation's database.
    await client.query(`DROP DATABASE ${identifier} WITH (FORCE)`);
  });
  try {
    await withAdmin(admin.toString(), factory, async (client) => {
      await client.query(`CREATE DATABASE ${identifier} TEMPLATE template0`);
      created = true;
      const { rows } = await client.query("SELECT oid FROM pg_database WHERE datname = $1", [name]);
      const value = rows[0]?.oid;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
        throw new Error("Created test database could not be identified.");
      }
      oid = value;
    });
  } catch (error) {
    if (created) {
      try { await dropOwnedDatabase(); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], "Test database initialization and cleanup failed."); }
    }
    throw error;
  }
  const connection = new URL(admin);
  connection.pathname = `/${name}`;
  let stopped = false;
  let stopping: Promise<void> | undefined;
  return {
    getConnectionUri: () => connection.toString(),
    async stop() {
      if (stopped) return;
      stopping ??= dropOwnedDatabase().then(() => { stopped = true; }).finally(() => { stopping = undefined; });
      await stopping;
    },
  };
}

export async function startTestPostgres(options: TestPostgresOptions = {}): Promise<TestPostgres> {
  const adminUrl = process.env["CANVAS_TEST_POSTGRES_ADMIN_URL"];
  if (adminUrl !== undefined) return startLocalTestPostgres(adminUrl);
  interface ContainerBuilder {
    withDatabase(value: string): ContainerBuilder;
    withUsername(value: string): ContainerBuilder;
    withPassword(value: string): ContainerBuilder;
    start(): Promise<{ getConnectionUri(): string; stop(): Promise<unknown> }>;
  }
  const { PostgreSqlContainer } = requirePersistence("@testcontainers/postgresql") as {
    PostgreSqlContainer: new (image: string) => ContainerBuilder;
  };
  let builder = new PostgreSqlContainer(POSTGRES_IMAGE);
  if (options.database !== undefined) builder = builder.withDatabase(options.database);
  if (options.username !== undefined) builder = builder.withUsername(options.username);
  if (options.password !== undefined) builder = builder.withPassword(options.password);
  const container = await builder.start();
  return { getConnectionUri: () => container.getConnectionUri(), async stop() { await container.stop(); } };
}
