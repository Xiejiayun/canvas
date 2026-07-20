/**
 * A26 acceptance checkpoint 1 — real HTTP generation + topology-diff + export.
 *
 * Task #145. Runs against the live A26 runtime (default http://127.0.0.1:3300,
 * project-demo). Writes an evidence bundle under artifacts/a24-acceptance/.
 *
 * Usage:  pnpm tsx scripts/a24-acceptance/run-checkpoint.ts
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  A26Client,
  DEFAULT_CONFIG,
  fingerprint,
  type GenerationRequest,
  type PrototypeKind,
  type TopologyFingerprint,
} from "./harness.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = join(HERE, "..", "..", "artifacts", "a24-acceptance");

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

interface GenerationEvidence {
  label: string;
  request: GenerationRequest;
  status: number;
  durationMs: number;
  provider?: string;
  topology?: TopologyFingerprint;
  export?: { svg: Check; png: Check };
}

const now = () => new Date().toISOString();
const runId = now().replace(/[:.]/g, "-");

async function main(): Promise<void> {
  const client = new A26Client();
  const checks: Check[] = [];
  const generations: GenerationEvidence[] = [];

  // 0. Liveness
  const health = await client.health();
  checks.push({
    name: "health",
    ok: health.ok,
    detail: `status=${health.status} body=${JSON.stringify(health.body)}`,
  });
  if (!health.ok) {
    await emit({ checks, generations, aborted: "server /health not ok" });
    process.exitCode = 1;
    return;
  }

  // Two different-prompt Web generations (topology-diff proof) + one Diagram.
  const plan: Array<{ label: string; req: GenerationRequest }> = [
    {
      label: "web-a",
      req: {
        idempotencyKey: `c2-${runId}-web-a`,
        intent:
          "A serene Kyoto ceramics studio site: hero, kiln process story, gallery of glazes, and a workshop booking page",
        kind: "web",
      },
    },
    {
      label: "web-b",
      req: {
        idempotencyKey: `c2-${runId}-web-b`,
        intent:
          "A wildfire incident command dashboard: live map, resource roster, evacuation zones, and situation reports",
        kind: "web",
      },
    },
    {
      label: "diagram-arch",
      req: {
        idempotencyKey: `c2-${runId}-arch`,
        intent:
          "System architecture for an event-driven order pipeline: API gateway, order service, payment service, Kafka bus, and a Postgres store",
        kind: "architecture",
      },
    },
    {
      label: "mobile-a",
      req: {
        idempotencyKey: `c2-${runId}-mobile-a`,
        intent:
          "A neighborhood plant-swap mobile app: home feed, plant detail, swap request flow, and a user profile",
        kind: "mobile",
      },
    },
  ];

  for (const { label, req } of plan) {
    const ev: GenerationEvidence = {
      label,
      request: req,
      status: 0,
      durationMs: 0,
    };
    const res = await client.generate(req);
    ev.status = res.status;
    ev.durationMs = res.durationMs;

    const okGen = res.ok && res.body?.generation?.status === "completed";
    checks.push({
      name: `generate:${label}`,
      ok: okGen,
      detail: `status=${res.status} genStatus=${res.body?.generation?.status} provider=${res.body?.generation?.provider} ${res.durationMs}ms`,
    });

    if (okGen) {
      ev.provider = res.body.generation.provider;
      const draft = res.body.drafts?.[0];
      if (draft?.revision?.document) {
        const doc = draft.revision.document;
        ev.topology = fingerprint(doc);
        // Export is diagram-only in the A26 runtime by contract: UI prototypes
        // must return 422, diagrams must return renderable SVG/PNG.
        const isDiagram = doc.kind === "diagram";
        const artifactId = draft.artifact.artifactId;
        const revisionId = draft.revision.revisionId;
        const svg = await client.exportSvg(artifactId, revisionId);
        const png = await client.exportPng(artifactId, revisionId);
        if (isDiagram) {
          ev.export = {
            svg: {
              name: `export.svg:${label}`,
              ok: svg.ok && typeof (svg.body as any)?.content === "string",
              detail: `status=${svg.status} len=${((svg.body as any)?.content ?? "").length}`,
            },
            png: {
              name: `export.png:${label}`,
              ok: png.ok && typeof (png.body as any)?.dataUrl === "string",
              detail: `status=${png.status} len=${((png.body as any)?.dataUrl ?? "").length}`,
            },
          };
        } else {
          ev.export = {
            svg: {
              name: `export.svg-rejected:${label}`,
              ok: svg.status === 422,
              detail: `status=${svg.status} (UI export must be 422)`,
            },
            png: {
              name: `export.png-rejected:${label}`,
              ok: png.status === 422,
              detail: `status=${png.status} (UI export must be 422)`,
            },
          };
        }
        checks.push(ev.export.svg, ev.export.png);
      }
    }
    generations.push(ev);
  }

  // Topology-diff proof: web-a vs web-b must differ structurally.
  const a = generations.find((g) => g.label === "web-a")?.topology;
  const b = generations.find((g) => g.label === "web-b")?.topology;
  if (a && b) {
    checks.push({
      name: "topology-diff:web-a!=web-b",
      ok: a.signature !== b.signature || a.name !== b.name,
      detail: `a=[${a.name} ${a.signature}] b=[${b.name} ${b.signature}]`,
    });
  }

  await emit({ checks, generations });

  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0) process.exitCode = 1;
}

async function emit(payload: {
  checks: Check[];
  generations: GenerationEvidence[];
  aborted?: string;
}): Promise<void> {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const bundle = {
    schema: "a24-acceptance/checkpoint@1",
    runId,
    generatedAt: now(),
    config: DEFAULT_CONFIG,
    summary: {
      total: payload.checks.length,
      passed: payload.checks.filter((c) => c.ok).length,
      failed: payload.checks.filter((c) => !c.ok).length,
      aborted: payload.aborted ?? null,
    },
    checks: payload.checks,
    generations: payload.generations,
  };
  const jsonPath = join(ARTIFACT_DIR, `checkpoint-${runId}.json`);
  const latestPath = join(ARTIFACT_DIR, "checkpoint-latest.json");
  const body = JSON.stringify(bundle, null, 2);
  await writeFile(jsonPath, body, "utf8");
  await writeFile(latestPath, body, "utf8");

  const line = (c: Check) => `${c.ok ? "PASS" : "FAIL"}  ${c.name}  —  ${c.detail}`;
  console.log(`\nA26 acceptance checkpoint  run=${runId}`);
  console.log(`target=${DEFAULT_CONFIG.baseUrl}  project=${DEFAULT_CONFIG.projectId}`);
  if (payload.aborted) console.log(`ABORTED: ${payload.aborted}`);
  for (const c of payload.checks) console.log(line(c));
  console.log(
    `\n${bundle.summary.passed}/${bundle.summary.total} passed  →  ${jsonPath}`,
  );
}

main().catch((err) => {
  console.error("harness crashed:", err);
  process.exitCode = 1;
});
