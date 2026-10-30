import type { Pool, PoolClient } from "pg";

export interface SqlRow {
  [column: string]: unknown;
}

export interface SqlResult {
  rows: SqlRow[];
  rowCount: number;
}

export interface SqlExecutor {
  query(text: string, params?: readonly unknown[]): Promise<SqlResult>;
}

export interface SqlClient extends SqlExecutor {
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

function toResult(result: { rows: unknown[]; rowCount: number | null }): SqlResult {
  return {
    rows: result.rows as SqlRow[],
    rowCount: result.rowCount ?? 0,
  };
}

export function bindSqlClientToTransaction(tx: SqlExecutor): SqlClient {
  return {
    query(text, params) {
      return tx.query(text, params);
    },
    async transaction(fn) {
      return fn(tx);
    },
  };
}

export function createPgSqlClient(pool: Pool): SqlClient {
  return {
    async query(text, params) {
      return toResult(await pool.query(text, params as unknown[] | undefined));
    },
    async transaction(fn) {
      const client: PoolClient = await pool.connect();
      try {
        await client.query("BEGIN");
        const executor: SqlExecutor = {
          async query(text, params) {
            return toResult(await client.query(text, params as unknown[] | undefined));
          },
        };
        const value = await fn(executor);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // A failed rollback must not replace the original transaction error.
        }
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
