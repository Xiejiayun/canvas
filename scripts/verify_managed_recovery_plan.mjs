import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const DEFAULT_PG17_TIMEOUT_BOUNDS = Object.freeze({
  statementSeconds: 60,
  lockSeconds: 5,
  idleInTransactionSessionSeconds: 60,
  transactionSeconds: 120,
});

const WRITER_PAUSE_ZERO_FIELDS = Object.freeze([
  "writableProductReplicas",
  "writableWorkersRunning",
  "externalWritersActive",
  "activeCanvasTransactions",
  "openCanvasWriteConnections",
]);

const UNSUPPORTED_TOC_TYPES = [
  "FOREIGN DATA WRAPPER",
  "TEXT SEARCH CONFIGURATION",
  "TEXT SEARCH DICTIONARY",
  "TEXT SEARCH PARSER",
  "TEXT SEARCH TEMPLATE",
  "PUBLICATION TABLES IN SCHEMA",
  "MATERIALIZED VIEW DATA",
  "MATERIALIZED VIEW",
  "PUBLICATION TABLE",
  "PROCEDURAL LANGUAGE",
  "EVENT TRIGGER",
  "FOREIGN TABLE",
  "ACCESS METHOD",
  "OPERATOR FAMILY",
  "OPERATOR CLASS",
  "SECURITY LABEL",
  "DEFAULT ACL",
  "USER MAPPING",
  "LARGE OBJECT",
  "SHELL TYPE",
  "PUBLICATION",
  "SUBSCRIPTION",
  "EXTENSION",
  "STATISTICS",
  "TABLESPACE",
  "COLLATION",
  "CONVERSION",
  "AGGREGATE",
  "PROCEDURE",
  "TRANSFORM",
  "DATABASE",
  "LANGUAGE",
  "DOMAIN",
  "SERVER",
  "VIEW",
  "TYPE",
  "CAST",
  "RULE",
  "OPERATOR",
  "BLOB",
  "BLOBS",
];

const REHEARSED_TOC_TYPES = [
  "SEQUENCE OWNED BY",
  "SEQUENCE SET",
  "TABLE DATA",
  "FK CONSTRAINT",
  "ROW SECURITY",
  "CONSTRAINT",
  "SEQUENCE",
  "FUNCTION",
  "TRIGGER",
  "DEFAULT",
  "SCHEMA",
  "POLICY",
  "INDEX",
  "TABLE",
  "COMMENT",
  "ACL",
];

const REHEARSED_META_SUBTYPES = [
  "FK CONSTRAINT",
  "CONSTRAINT",
  "SEQUENCE",
  "FUNCTION",
  "TRIGGER",
  "COLUMN",
  "POLICY",
  "INDEX",
  "TABLE",
];

const PG17_HEADER_TIMEOUT_SPECS = Object.freeze([
  {
    key: "statementSeconds",
    setting: "statement_timeout",
    exactStatement: "SET statement_timeout = 0;",
  },
  {
    key: "lockSeconds",
    setting: "lock_timeout",
    exactStatement: "SET lock_timeout = 0;",
  },
  {
    key: "idleInTransactionSessionSeconds",
    setting: "idle_in_transaction_session_timeout",
    exactStatement: "SET idle_in_transaction_session_timeout = 0;",
  },
  {
    key: "transactionSeconds",
    setting: "transaction_timeout",
    exactStatement: "SET transaction_timeout = 0;",
  },
]);

const KNOWN_PG17_HEADER_PRELUDE_PATTERNS = [
  /^SET\s+client_encoding\s*=\s*'[^']*';$/iu,
  /^SET\s+standard_conforming_strings\s*=\s*(?:on|off);$/iu,
  /^SELECT\s+pg_catalog\.set_config\(\s*'search_path'\s*,\s*'[^']*'\s*,\s*(?:true|false)\s*\);$/iu,
  /^SET\s+check_function_bodies\s*=\s*(?:true|false);$/iu,
  /^SET\s+xmloption\s*=\s*(?:content|document);$/iu,
  /^SET\s+client_min_messages\s*=\s*[a-z]+;$/iu,
  /^SET\s+row_security\s*=\s*(?:on|off);$/iu,
  /^SET\s+default_tablespace\s*=\s*'[^']*';$/iu,
  /^SET\s+default_table_access_method\s*=\s*[a-z_][a-z0-9_]*;$/iu,
  /^SET\s+default_toast_compression\s*=\s*[a-z_][a-z0-9_]*;$/iu,
  /^\\restrict\s+[A-Za-z0-9_-]+$/u,
];

function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function requirePositiveInteger(value, label) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value;
}

function isZeroInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value === 0;
}

function matchesPrefixToken(text, prefix) {
  if (!text.startsWith(prefix)) {
    return false;
  }
  const nextChar = text.slice(prefix.length, prefix.length + 1);
  return nextChar !== "" && /\s/u.test(nextChar);
}

function findMatchingPrefix(text, candidates) {
  for (const candidate of candidates) {
    if (matchesPrefixToken(text, candidate)) {
      return candidate;
    }
  }
  return null;
}

function splitFirstToken(text) {
  const trimmed = text.trimStart();
  const match = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(trimmed);
  if (!match) {
    return { token: "", rest: "" };
  }
  return { token: match[1], rest: (match[2] ?? "").trimStart() };
}

export function validateWriterPauseEvidence(sample) {
  if (!isPlainObject(sample)) {
    throw new Error("Writer pause evidence must be a JSON object");
  }

  const allWritersStopped = WRITER_PAUSE_ZERO_FIELDS.every((field) => isZeroInteger(sample[field]));
  const reliesOnlyOnGenerationDrain = sample.generationDrainOnly === true
    || sample.generation_drain_only === true
    || sample.mode === "generationDrain"
    || sample.mode === "generation_drain";
  const activeGenerationLease = sample.generationLeaseActive === true
    || sample.generation_lease_active === true
    || sample.generationDrain === true
    || sample.generation_drain === true;

  if (reliesOnlyOnGenerationDrain || (activeGenerationLease && !allWritersStopped)) {
    throw new Error(
      "Cannot rely on the 15-minute generationDrain (generation_drain) lease alone: "
      + "generation drain only pauses interactive generation and does not stop saves, "
      + "uploads, exports, or background workers. Stop all writable Product revisions/replicas, "
      + "workers, external writers, active Canvas transactions, and open Canvas write connections first.",
    );
  }

  const failingFields = [];
  for (const field of WRITER_PAUSE_ZERO_FIELDS) {
    if (!isZeroInteger(sample[field])) {
      const observed = Object.hasOwn(sample, field) ? JSON.stringify(sample[field]) : "<missing>";
      failingFields.push(`${field}=${observed}`);
    }
  }
  if (failingFields.length > 0) {
    throw new Error(
      `Writer pause evidence failed; expected all writer/transaction counts to be 0 (${failingFields.join(", ")})`,
    );
  }

  return {
    ok: true,
    writableProductReplicas: 0,
    writableWorkersRunning: 0,
    externalWritersActive: 0,
    activeCanvasTransactions: 0,
    openCanvasWriteConnections: 0,
  };
}

export function filterPgRestoreToc(tocText, options = {}) {
  if (typeof tocText !== "string") {
    throw new Error("tocText must be a string");
  }
  if (options !== undefined && !isPlainObject(options)) {
    throw new Error("options must be a plain object");
  }
  const schemaName = options.schemaName === undefined ? "canvas" : options.schemaName;
  if (typeof schemaName !== "string" || schemaName.length === 0 || /\s/u.test(schemaName)) {
    throw new Error("options.schemaName must be a non-empty identifier without whitespace");
  }

  const newline = tocText.includes("\r\n") ? "\r\n" : "\n";
  const rawLines = tocText.split(/\r?\n/u);
  const keptOutputLines = [];
  const strippedEntries = [];
  const keptEntries = [];

  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rawLines[index];
    const lineNumber = index + 1;
    const trimmed = rawLine.trim();

    if (trimmed === "" || trimmed.startsWith(";")) {
      keptOutputLines.push(rawLine);
      continue;
    }

    if (/\bSET\s+(?:(?:LOCAL|SESSION)\s+)?(?:SESSION\s+AUTHORIZATION|ROLE)\b/iu.test(trimmed)) {
      throw new Error(`Unexpected role/session authorization directive in TOC on line ${lineNumber}: ${trimmed}`);
    }

    const tocMatch = /^(\d+);\s+(\d+)\s+(\d+)\s+(.+)$/u.exec(trimmed);
    if (!tocMatch) {
      throw new Error(`Malformed or unexpected non-comment TOC line on line ${lineNumber}: ${trimmed}`);
    }

    const body = tocMatch[4];
    const unsupportedType = findMatchingPrefix(body, UNSUPPORTED_TOC_TYPES);
    if (unsupportedType !== null) {
      throw new Error(`Unsupported pg_restore TOC object type "${unsupportedType}" on line ${lineNumber}: ${trimmed}`);
    }

    const entryType = findMatchingPrefix(body, REHEARSED_TOC_TYPES);
    if (entryType === null) {
      throw new Error(`Unexpected pg_restore TOC object type on line ${lineNumber}: ${trimmed}`);
    }

    const afterType = body.slice(entryType.length).trimStart();
    const { token: namespace, rest: afterNamespace } = splitFirstToken(afterType);
    if (namespace === "" || afterNamespace === "") {
      throw new Error(`Incomplete pg_restore TOC entry for "${entryType}" on line ${lineNumber}: ${trimmed}`);
    }

    if (entryType === "SCHEMA") {
      const { token: targetSchema } = splitFirstToken(afterNamespace);
      if (namespace !== "-" || targetSchema === "") {
        throw new Error(`Unexpected SCHEMA TOC entry format on line ${lineNumber}: ${trimmed}`);
      }
      if (targetSchema !== schemaName) {
        throw new Error(`Unexpected SCHEMA DDL outside "${schemaName}" (found "${targetSchema}") on line ${lineNumber}`);
      }
      strippedEntries.push(trimmed);
      continue;
    }

    if (entryType === "COMMENT" || entryType === "ACL") {
      if (namespace === "-") {
        const { token: metaKind, rest: afterMetaKind } = splitFirstToken(afterNamespace);
        const { token: targetSchema } = splitFirstToken(afterMetaKind);
        if (metaKind !== "SCHEMA" || targetSchema === "") {
          throw new Error(
            `Unsupported ${entryType} entry outside schema "${schemaName}" on line ${lineNumber}: ${trimmed}`,
          );
        }
        if (targetSchema !== schemaName) {
          throw new Error(
            `Unexpected ${entryType} - SCHEMA entry for "${targetSchema}" (expected "${schemaName}") on line ${lineNumber}`,
          );
        }
        strippedEntries.push(trimmed);
        continue;
      }

      if (namespace !== schemaName) {
        throw new Error(
          `Unexpected ${entryType} entry outside schema "${schemaName}" (found "${namespace}") on line ${lineNumber}`,
        );
      }

      const subType = findMatchingPrefix(afterNamespace, REHEARSED_META_SUBTYPES);
      if (subType === null || afterNamespace.slice(subType.length).trim() === "") {
        throw new Error(
          `Unsupported ${entryType} target inside schema "${schemaName}" on line ${lineNumber}: ${trimmed}`,
        );
      }

      keptEntries.push(trimmed);
      keptOutputLines.push(rawLine);
      continue;
    }

    if (namespace !== schemaName) {
      throw new Error(
        `Unexpected ${entryType} entry outside schema "${schemaName}" (found "${namespace}") on line ${lineNumber}`,
      );
    }

    keptEntries.push(trimmed);
    keptOutputLines.push(rawLine);
  }

  if (keptEntries.length === 0) {
    throw new Error(`pg_restore TOC contains no restorable entries for schema "${schemaName}"`);
  }

  return {
    filteredTocText: keptOutputLines.join(newline),
    strippedEntries,
    keptCount: keptEntries.length,
  };
}

function normalizeTimeoutBounds(bounds) {
  if (!isPlainObject(bounds)) {
    throw new Error("timeout bounds must be a plain object");
  }
  return {
    statementSeconds: requirePositiveInteger(bounds.statementSeconds, "bounds.statementSeconds"),
    lockSeconds: requirePositiveInteger(bounds.lockSeconds, "bounds.lockSeconds"),
    idleInTransactionSessionSeconds: requirePositiveInteger(
      bounds.idleInTransactionSessionSeconds,
      "bounds.idleInTransactionSessionSeconds",
    ),
    transactionSeconds: requirePositiveInteger(bounds.transactionSeconds, "bounds.transactionSeconds"),
  };
}

function scanSqlOutsideComments(sql) {
  let withStrings = "";
  let withMaskedSingleQuotes = "";
  let index = 0;

  while (index < sql.length) {
    const ch = sql[index];
    const next = sql[index + 1];

    // Line comment
    if (ch === "-" && next === "-") {
      while (index < sql.length && sql[index] !== "\n") {
        index += 1;
      }
      continue;
    }

    // Nested block comment
    if (ch === "/" && next === "*") {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth > 0) {
        if (sql[index] === "/" && sql[index + 1] === "*") {
          depth += 1;
          index += 2;
        } else if (sql[index] === "*" && sql[index + 1] === "/") {
          depth -= 1;
          index += 2;
        } else {
          if (sql[index] === "\n") {
            withStrings += "\n";
            withMaskedSingleQuotes += "\n";
          }
          index += 1;
        }
      }
      withStrings += " ";
      withMaskedSingleQuotes += " ";
      continue;
    }

    // E'...' escaped string literal
    if ((ch === "E" || ch === "e") && next === "'" && (index === 0 || !/[A-Za-z0-9_]/u.test(sql[index - 1]))) {
      let literal = `${ch}'`;
      index += 2;
      while (index < sql.length) {
        const current = sql[index];
        if (current === "\\" && index + 1 < sql.length) {
          literal += sql.slice(index, index + 2);
          index += 2;
          continue;
        }
        if (current === "'") {
          literal += "'";
          index += 1;
          if (sql[index] === "'") {
            literal += "'";
            index += 1;
            continue;
          }
          break;
        }
        literal += current;
        index += 1;
      }
      withStrings += literal;
      withMaskedSingleQuotes += "''";
      continue;
    }

    // Standard single-quoted string literal
    if (ch === "'") {
      let literal = "'";
      index += 1;
      while (index < sql.length) {
        const current = sql[index];
        literal += current;
        index += 1;
        if (current === "'") {
          if (sql[index] === "'") {
            literal += "'";
            index += 1;
            continue;
          }
          break;
        }
      }
      withStrings += literal;
      withMaskedSingleQuotes += "''";
      continue;
    }

    // Double-quoted identifier
    if (ch === "\"") {
      let ident = "\"";
      index += 1;
      while (index < sql.length) {
        const current = sql[index];
        ident += current;
        index += 1;
        if (current === "\"") {
          if (sql[index] === "\"") {
            ident += "\"";
            index += 1;
            continue;
          }
          break;
        }
      }
      withStrings += ident;
      withMaskedSingleQuotes += ident;
      continue;
    }

    // Dollar-quoted block (e.g. function bodies $$ ... $$) — keep intact in both views
    if (ch === "$") {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/u.exec(sql.slice(index));
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = sql.indexOf(tag, index + tag.length);
        if (end !== -1) {
          const block = sql.slice(index, end + tag.length);
          withStrings += block;
          withMaskedSingleQuotes += block;
          index = end + tag.length;
          continue;
        }
      }
    }

    withStrings += ch;
    withMaskedSingleQuotes += ch;
    index += 1;
  }

  return { withStrings, withMaskedSingleQuotes };
}

function assertNoForbiddenSqlDirectives(remainingSqlText) {
  const { withStrings, withMaskedSingleQuotes } = scanSqlOutsideComments(remainingSqlText);

  const maskedChecks = [
    {
      label: "SET ... timeout",
      pattern: /\bSET\s+(?:(?:LOCAL|SESSION)\s+)?(?:"[A-Za-z0-9_]*timeout"|[A-Za-z_][A-Za-z0-9_]*timeout)\b/iu,
    },
    {
      label: "RESET ... timeout / RESET ALL / RESET ROLE",
      pattern: /\bRESET\s+(?:ALL\b|(?:"[A-Za-z0-9_]*timeout"|[A-Za-z_][A-Za-z0-9_]*timeout)\b|ROLE\b|SESSION\s+AUTHORIZATION\b)/iu,
    },
    {
      label: "DISCARD ALL",
      pattern: /\bDISCARD\s+ALL\b/iu,
    },
    {
      label: "SET ROLE",
      pattern: /\bSET\s+(?:(?:LOCAL|SESSION)\s+)?ROLE\b/iu,
    },
    {
      label: "SET SESSION AUTHORIZATION",
      pattern: /\bSET\s+(?:(?:LOCAL|SESSION)\s+)?SESSION\s+AUTHORIZATION\b/iu,
    },
  ];

  for (const { label, pattern } of maskedChecks) {
    const match = pattern.exec(withMaskedSingleQuotes);
    if (match) {
      throw new Error(`Forbidden SQL statement (${label}) outside known PG17 header: ${match[0]}`);
    }
  }

  const setConfigMatch = /\b(?:pg_catalog\s*\.\s*)?set_config\s*\([^;]*?(?:timeout|'\s*(?:role|session_authorization)\s*')/iu.exec(
    withStrings,
  );
  if (setConfigMatch) {
    throw new Error(
      `Forbidden SQL statement (set_config timeout/role override) outside known PG17 header: ${setConfigMatch[0]}`,
    );
  }
}

export function rewritePg17RestoreTimeouts(sqlText, bounds = DEFAULT_PG17_TIMEOUT_BOUNDS) {
  if (typeof sqlText !== "string") {
    throw new Error("sqlText must be a string");
  }
  const normalizedBounds = normalizeTimeoutBounds(bounds);
  const newline = sqlText.includes("\r\n") ? "\r\n" : "\n";
  const lines = sqlText.split(/\r?\n/u);

  const headerSpecByStatement = new Map();
  const seenCounts = new Map();
  for (const spec of PG17_HEADER_TIMEOUT_SPECS) {
    headerSpecByStatement.set(spec.exactStatement, spec);
    seenCounts.set(spec.setting, 0);
  }

  const rewrittenLines = [];
  const remainingLines = [];
  let headerOpen = true;
  let inCopyData = false;
  let pendingStatement = "";

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const lineNumber = index + 1;
    const trimmed = rawLine.trim();

    if (inCopyData) {
      rewrittenLines.push(rawLine);
      remainingLines.push("");
      if (trimmed === "\\.") {
        inCopyData = false;
      }
      continue;
    }

    const headerSpec = headerSpecByStatement.get(trimmed);
    if (headerSpec !== undefined) {
      const priorCount = seenCounts.get(headerSpec.setting);
      if (priorCount > 0) {
        throw new Error(`Duplicate PG17 header timeout statement on line ${lineNumber}: ${trimmed}`);
      }
      if (!headerOpen) {
        throw new Error(
          `PG17 header timeout statement appeared after user DDL/DML on line ${lineNumber}: ${trimmed}`,
        );
      }
      seenCounts.set(headerSpec.setting, priorCount + 1);
      const seconds = normalizedBounds[headerSpec.key];
      const replacement = `SET LOCAL ${headerSpec.setting} = '${seconds}s';`;
      rewrittenLines.push(replacement);
      remainingLines.push("");
      continue;
    }

    rewrittenLines.push(rawLine);
    remainingLines.push(rawLine);

    if (trimmed === "" || trimmed.startsWith("--")) {
      continue;
    }

    if (headerOpen) {
      const isKnownPrelude = KNOWN_PG17_HEADER_PRELUDE_PATTERNS.some((pattern) => pattern.test(trimmed));
      if (!isKnownPrelude) {
        const missingInHeader = PG17_HEADER_TIMEOUT_SPECS
          .filter((spec) => seenCounts.get(spec.setting) === 0)
          .map((spec) => spec.exactStatement);
        if (missingInHeader.length > 0) {
          throw new Error(
            `Missing required PG17 header statement(s) before user DDL/DML or unknown header line ${lineNumber} ("${trimmed}"): ${missingInHeader.join(", ")}`,
          );
        }
        headerOpen = false;
      }
    }

    const { withMaskedSingleQuotes } = scanSqlOutsideComments(rawLine);
    const statementPart = withMaskedSingleQuotes.trim();
    if (statementPart !== "") {
      pendingStatement = pendingStatement === "" ? statementPart : `${pendingStatement}\n${statementPart}`;
      if (pendingStatement.endsWith(";")) {
        if (/(?:^|;)\s*COPY\b[^;]*\bFROM\s+stdin\s*;$/iu.test(pendingStatement)) {
          inCopyData = true;
        }
        pendingStatement = "";
      }
    }
  }

  if (inCopyData) {
    throw new Error("Unterminated COPY ... FROM stdin block in SQL");
  }

  const missingAtEnd = PG17_HEADER_TIMEOUT_SPECS
    .filter((spec) => seenCounts.get(spec.setting) === 0)
    .map((spec) => spec.exactStatement);
  if (missingAtEnd.length > 0) {
    throw new Error(`Missing required PG17 header statement(s): ${missingAtEnd.join(", ")}`);
  }

  assertNoForbiddenSqlDirectives(remainingLines.join("\n"));

  return {
    rewrittenSqlText: rewrittenLines.join(newline),
    appliedTimeouts: {
      statement_timeout: `${normalizedBounds.statementSeconds}s`,
      lock_timeout: `${normalizedBounds.lockSeconds}s`,
      idle_in_transaction_session_timeout: `${normalizedBounds.idleInTransactionSessionSeconds}s`,
      transaction_timeout: `${normalizedBounds.transactionSeconds}s`,
    },
  };
}

function normalizeMigrationLedger(migrations, side) {
  if (!Array.isArray(migrations)) {
    throw new Error(`Migration ledger on ${side} snapshot must be an array`);
  }
  return migrations.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new Error(`Migration entry at index ${index} on ${side} snapshot must be an object`);
    }
    const validVersion = (typeof entry.version === "number" && Number.isSafeInteger(entry.version))
      || (typeof entry.version === "string" && entry.version.trim() !== "");
    if (!validVersion) {
      throw new Error(`Migration entry at index ${index} on ${side} snapshot has invalid version`);
    }
    const name = requireNonEmptyString(entry.name, `${side}.migrations[${index}].name`);
    const checksum = requireNonEmptyString(entry.checksum, `${side}.migrations[${index}].checksum`);
    return {
      version: typeof entry.version === "string" ? entry.version.trim() : entry.version,
      name,
      checksum,
    };
  });
}

function normalizeTableMap(tables, side) {
  const result = new Map();
  if (Array.isArray(tables)) {
    for (let index = 0; index < tables.length; index += 1) {
      const entry = tables[index];
      if (!isPlainObject(entry)) {
        throw new Error(`Table entry at index ${index} on ${side} snapshot must be an object`);
      }
      const name = requireNonEmptyString(entry.name, `${side}.tables[${index}].name`);
      if (result.has(name)) {
        throw new Error(`Duplicate table "${name}" in ${side} snapshot`);
      }
      if (typeof entry.rowCount !== "number" || !Number.isSafeInteger(entry.rowCount) || entry.rowCount < 0) {
        throw new Error(`Table "${name}" on ${side} snapshot has invalid rowCount`);
      }
      const contentSha256 = requireNonEmptyString(
        entry.contentSha256,
        `${side}.tables[${index}].contentSha256`,
      );
      result.set(name, { name, rowCount: entry.rowCount, contentSha256 });
    }
    return result;
  }

  if (isPlainObject(tables)) {
    for (const [rawKey, entry] of Object.entries(tables)) {
      const name = requireNonEmptyString(rawKey, `${side}.tables key`);
      if (!isPlainObject(entry)) {
        throw new Error(`Table entry "${name}" on ${side} snapshot must be an object`);
      }
      if (entry.name !== undefined && entry.name !== name) {
        throw new Error(`Table entry "${name}" on ${side} snapshot has mismatched name "${entry.name}"`);
      }
      if (typeof entry.rowCount !== "number" || !Number.isSafeInteger(entry.rowCount) || entry.rowCount < 0) {
        throw new Error(`Table "${name}" on ${side} snapshot has invalid rowCount`);
      }
      const contentSha256 = requireNonEmptyString(
        entry.contentSha256,
        `${side}.tables["${name}"].contentSha256`,
      );
      result.set(name, { name, rowCount: entry.rowCount, contentSha256 });
    }
    return result;
  }

  throw new Error(`Table summary on ${side} snapshot must be an array or map`);
}

function validateSequenceLastValue(value, label) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`${label} must be an integer`);
    }
    return value;
  }
  if (typeof value === "string" && /^-?\d+$/u.test(value.trim())) {
    return value.trim();
  }
  throw new Error(`${label} must be an integer or integer string`);
}

function normalizeSequenceMap(sequences, side) {
  const result = new Map();
  if (Array.isArray(sequences)) {
    for (let index = 0; index < sequences.length; index += 1) {
      const entry = sequences[index];
      if (!isPlainObject(entry)) {
        throw new Error(`Sequence entry at index ${index} on ${side} snapshot must be an object`);
      }
      const name = requireNonEmptyString(entry.name, `${side}.sequences[${index}].name`);
      if (result.has(name)) {
        throw new Error(`Duplicate sequence "${name}" in ${side} snapshot`);
      }
      const lastValue = validateSequenceLastValue(entry.lastValue, `${side}.sequences[${index}].lastValue`);
      if (typeof entry.isCalled !== "boolean") {
        throw new Error(`Sequence "${name}" on ${side} snapshot must have boolean isCalled`);
      }
      result.set(name, { name, lastValue, isCalled: entry.isCalled });
    }
    return result;
  }

  if (isPlainObject(sequences)) {
    for (const [rawKey, entry] of Object.entries(sequences)) {
      const name = requireNonEmptyString(rawKey, `${side}.sequences key`);
      if (!isPlainObject(entry)) {
        throw new Error(`Sequence entry "${name}" on ${side} snapshot must be an object`);
      }
      if (entry.name !== undefined && entry.name !== name) {
        throw new Error(`Sequence entry "${name}" on ${side} snapshot has mismatched name "${entry.name}"`);
      }
      const lastValue = validateSequenceLastValue(entry.lastValue, `${side}.sequences["${name}"].lastValue`);
      if (typeof entry.isCalled !== "boolean") {
        throw new Error(`Sequence "${name}" on ${side} snapshot must have boolean isCalled`);
      }
      result.set(name, { name, lastValue, isCalled: entry.isCalled });
    }
    return result;
  }

  throw new Error(`Sequence summary on ${side} snapshot must be an array or map`);
}

function valuesEqual(left, right) {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => valuesEqual(item, right[index]));
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    if (!valuesEqual(leftKeys, rightKeys)) {
      return false;
    }
    return leftKeys.every((key) => valuesEqual(left[key], right[key]));
  }
  return false;
}

function validateNamespaceSide(namespace, side) {
  if (!isPlainObject(namespace)) {
    throw new Error(`Namespace metadata on ${side} snapshot must be an object`);
  }
  if (namespace.owner !== undefined && namespace.owner !== "canvas_app") {
    throw new Error(
      `Namespace owner mismatch on ${side} snapshot: expected "canvas_app", observed ${JSON.stringify(namespace.owner)}`,
    );
  }
}

export function verifySnapshotDigestParity(before, after) {
  if (!isPlainObject(before) || !isPlainObject(after)) {
    throw new Error("Both before and after snapshot summaries must be plain objects");
  }

  const beforeMigrations = normalizeMigrationLedger(before.migrations, "before");
  const afterMigrations = normalizeMigrationLedger(after.migrations, "after");
  if (beforeMigrations.length !== afterMigrations.length) {
    throw new Error(
      `Migration ledger length mismatch: expected ${beforeMigrations.length}, observed ${afterMigrations.length}`,
    );
  }
  for (let index = 0; index < beforeMigrations.length; index += 1) {
    const expected = beforeMigrations[index];
    const observed = afterMigrations[index];
    if (
      expected.version !== observed.version
      || expected.name !== observed.name
      || expected.checksum !== observed.checksum
    ) {
      throw new Error(
        `Migration ledger mismatch at index ${index}: `
        + `expected (${expected.version}, ${expected.name}, ${expected.checksum}), `
        + `observed (${observed.version}, ${observed.name}, ${observed.checksum})`,
      );
    }
  }

  const beforeTables = normalizeTableMap(before.tables, "before");
  const afterTables = normalizeTableMap(after.tables, "after");
  for (const [name, expected] of beforeTables.entries()) {
    const observed = afterTables.get(name);
    if (observed === undefined) {
      throw new Error(`Table parity mismatch: missing table "${name}" in post-restore snapshot`);
    }
    if (expected.rowCount !== observed.rowCount) {
      throw new Error(
        `Table rowCount mismatch for "${name}": expected ${expected.rowCount}, observed ${observed.rowCount}`,
      );
    }
    if (expected.contentSha256 !== observed.contentSha256) {
      throw new Error(
        `Table contentSha256 mismatch for "${name}": expected ${expected.contentSha256}, observed ${observed.contentSha256}`,
      );
    }
  }
  for (const name of afterTables.keys()) {
    if (!beforeTables.has(name)) {
      throw new Error(`Table parity mismatch: unexpected extra table "${name}" in post-restore snapshot`);
    }
  }

  const beforeSequences = normalizeSequenceMap(before.sequences, "before");
  const afterSequences = normalizeSequenceMap(after.sequences, "after");
  for (const [name, expected] of beforeSequences.entries()) {
    const observed = afterSequences.get(name);
    if (observed === undefined) {
      throw new Error(`Sequence parity mismatch: missing sequence "${name}" in post-restore snapshot`);
    }
    if (expected.lastValue !== observed.lastValue) {
      throw new Error(
        `Sequence lastValue mismatch for "${name}": expected ${expected.lastValue}, observed ${observed.lastValue}`,
      );
    }
    if (expected.isCalled !== observed.isCalled) {
      throw new Error(
        `Sequence isCalled mismatch for "${name}": expected ${expected.isCalled}, observed ${observed.isCalled}`,
      );
    }
  }
  for (const name of afterSequences.keys()) {
    if (!beforeSequences.has(name)) {
      throw new Error(`Sequence parity mismatch: unexpected extra sequence "${name}" in post-restore snapshot`);
    }
  }

  if (before.namespace !== undefined) {
    validateNamespaceSide(before.namespace, "before");
  }
  if (after.namespace !== undefined) {
    validateNamespaceSide(after.namespace, "after");
  }
  if (before.namespace !== undefined && after.namespace !== undefined) {
    if (!valuesEqual(before.namespace.oid, after.namespace.oid)) {
      throw new Error(
        `Namespace oid mismatch: expected ${JSON.stringify(before.namespace.oid)}, observed ${JSON.stringify(after.namespace.oid)}`,
      );
    }
    if (!valuesEqual(before.namespace.owner, after.namespace.owner)) {
      throw new Error(
        `Namespace owner mismatch: expected ${JSON.stringify(before.namespace.owner)}, observed ${JSON.stringify(after.namespace.owner)}`,
      );
    }
    if (!valuesEqual(before.namespace.acl, after.namespace.acl)) {
      throw new Error(
        `Namespace acl mismatch: expected ${JSON.stringify(before.namespace.acl)}, observed ${JSON.stringify(after.namespace.acl)}`,
      );
    }
  }

  return {
    ok: true,
    migrationCount: beforeMigrations.length,
    tableCount: beforeTables.size,
    sequenceCount: beforeSequences.size,
  };
}

function readJsonFile(filePath, label) {
  const resolved = resolve(process.cwd(), filePath);
  const raw = readFileSync(resolved, "utf8");
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in ${label} (${filePath}): ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseCliArgs(argv) {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    return { mode: "help", requestedHelp: argv.length > 0 };
  }

  let action = null;
  let schemaName;
  let outputPath;

  function setAction(next) {
    if (action !== null) {
      throw new Error(`Specify only one primary action (got both ${action.flag} and ${next.flag})`);
    }
    action = next;
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--verify-pause") {
      const filePath = argv[++index];
      if (filePath === undefined || filePath.startsWith("--")) {
        throw new Error("--verify-pause requires <json>");
      }
      setAction({ flag: "--verify-pause", mode: "verify-pause", filePath });
      continue;
    }
    if (arg === "--filter-toc") {
      const filePath = argv[++index];
      if (filePath === undefined || filePath.startsWith("--")) {
        throw new Error("--filter-toc requires <toc-file>");
      }
      setAction({ flag: "--filter-toc", mode: "filter-toc", filePath });
      continue;
    }
    if (arg === "--rewrite-timeouts") {
      const filePath = argv[++index];
      if (filePath === undefined || filePath.startsWith("--")) {
        throw new Error("--rewrite-timeouts requires <sql-file>");
      }
      setAction({ flag: "--rewrite-timeouts", mode: "rewrite-timeouts", filePath });
      continue;
    }
    if (arg === "--verify-parity") {
      const beforePath = argv[++index];
      const afterPath = argv[++index];
      if (
        beforePath === undefined
        || afterPath === undefined
        || beforePath.startsWith("--")
        || afterPath.startsWith("--")
      ) {
        throw new Error("--verify-parity requires <before.json> <after.json>");
      }
      setAction({ flag: "--verify-parity", mode: "verify-parity", beforePath, afterPath });
      continue;
    }
    if (arg === "--schema") {
      const value = argv[++index];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--schema requires <schema-name>");
      }
      if (schemaName !== undefined) {
        throw new Error("Duplicate argument: --schema");
      }
      schemaName = value;
      continue;
    }
    if (arg === "--output") {
      const value = argv[++index];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--output requires <file-path>");
      }
      if (outputPath !== undefined) {
        throw new Error("Duplicate argument: --output");
      }
      outputPath = value;
      continue;
    }
    throw new Error(`Unsupported argument: ${arg}`);
  }

  if (action === null) {
    throw new Error("Missing action flag");
  }
  if (schemaName !== undefined && action.mode !== "filter-toc") {
    throw new Error("--schema is only supported with --filter-toc");
  }
  if (outputPath !== undefined && action.mode !== "filter-toc" && action.mode !== "rewrite-timeouts") {
    throw new Error("--output is only supported with --filter-toc and --rewrite-timeouts");
  }

  return { ...action, schemaName, outputPath };
}

function usageText() {
  return [
    "Usage: node scripts/verify_managed_recovery_plan.mjs <action>",
    "  --verify-pause <json>",
    "  --filter-toc <toc-file> [--schema <name>] [--output <file>]",
    "  --rewrite-timeouts <sql-file> [--output <file>]",
    "  --verify-parity <before.json> <after.json>",
    "",
  ].join("\n");
}

function main(argv) {
  const parsed = parseCliArgs(argv);
  if (parsed.mode === "help") {
    if (parsed.requestedHelp) {
      process.stdout.write(usageText());
      return;
    }
    process.stderr.write(usageText());
    process.exitCode = 1;
    return;
  }

  if (parsed.mode === "verify-pause") {
    const sample = readJsonFile(parsed.filePath, "pause evidence");
    const result = validateWriterPauseEvidence(sample);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (parsed.mode === "filter-toc") {
    const tocText = readFileSync(resolve(process.cwd(), parsed.filePath), "utf8");
    const result = filterPgRestoreToc(
      tocText,
      parsed.schemaName === undefined ? {} : { schemaName: parsed.schemaName },
    );
    if (parsed.outputPath !== undefined) {
      const resolvedOutput = resolve(process.cwd(), parsed.outputPath);
      writeFileSync(resolvedOutput, result.filteredTocText, "utf8");
      process.stdout.write(`${JSON.stringify({
        ok: true,
        strippedCount: result.strippedEntries.length,
        strippedEntries: result.strippedEntries,
        keptCount: result.keptCount,
        outputPath: resolvedOutput,
      }, null, 2)}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify({
      ok: true,
      strippedCount: result.strippedEntries.length,
      strippedEntries: result.strippedEntries,
      keptCount: result.keptCount,
      filteredTocText: result.filteredTocText,
    }, null, 2)}\n`);
    return;
  }

  if (parsed.mode === "rewrite-timeouts") {
    const sqlText = readFileSync(resolve(process.cwd(), parsed.filePath), "utf8");
    const result = rewritePg17RestoreTimeouts(sqlText);
    if (parsed.outputPath !== undefined) {
      const resolvedOutput = resolve(process.cwd(), parsed.outputPath);
      writeFileSync(resolvedOutput, result.rewrittenSqlText, "utf8");
      process.stdout.write(`${JSON.stringify({
        ok: true,
        appliedTimeouts: result.appliedTimeouts,
        outputPath: resolvedOutput,
      }, null, 2)}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify({
      ok: true,
      appliedTimeouts: result.appliedTimeouts,
      rewrittenSqlText: result.rewrittenSqlText,
    }, null, 2)}\n`);
    return;
  }

  if (parsed.mode === "verify-parity") {
    const before = readJsonFile(parsed.beforePath, "before snapshot");
    const after = readJsonFile(parsed.afterPath, "after snapshot");
    const result = verifySnapshotDigestParity(before, after);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
