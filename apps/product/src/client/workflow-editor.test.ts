import { describe, expect, it } from "vitest";
import {
  validateWorkflowGraphDocument,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph/client";

import {
  connectWorkflowGraph,
  createWorkflowBlock,
  expandWorkflowListItems,
  readWorkflowDeepResearch,
  readWorkflowBrowser,
  readWorkflowDeliverable,
  readWorkflowImages,
  readWorkflowListItems,
  readWorkflowTable,
  removeWorkflowBlocks,
  workflowTableCsv,
  workflowConfigSummary,
  workflowDeepResearchMarkdown,
  workflowRunIssue,
  workflowStarterBlocks,
} from "./workflow-editor";

const NOW = "2026-07-31T12:00:00.000Z";

function graph(): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: workflowStarterBlocks("input-1"),
    edges: [],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("workflow editor semantics", () => {
  it("creates a runnable starter and closed defaults for every block kind", () => {
    const starter = graph();
    validateWorkflowGraphDocument(starter);
    expect(workflowRunIssue(starter)).toBeUndefined();

    const kinds = ["input", "source", "list", "table", "prompt", "research", "deep-research", "browser", "image", "prototype", "diagram", "native-edit", "review", "export"] as const;
    const expanded = {
      ...starter,
      blocks: kinds.map((kind, index) => createWorkflowBlock(kind, `${kind}-1`, index)),
    };
    validateWorkflowGraphDocument(expanded);
    expect(expanded.blocks.map((block) => block.kind)).toEqual(kinds);
    const deepResearch = expanded.blocks.find((block) => block.kind === "deep-research");
    expect(deepResearch?.kind === "deep-research" && deepResearch.config.webSearch).toBe(false);
    const browser = expanded.blocks.find((block) => block.kind === "browser");
    expect(browser?.kind === "browser" && browser.config.readOnly).toBe(true);
    const image = expanded.blocks.find((block) => block.kind === "image");
    expect(image?.kind === "image" && workflowConfigSummary(image)).toBe("Generate · 1024x1024 · medium · PNG");
    const exportBlock = expanded.blocks.find((block) => block.kind === "export");
    expect(exportBlock?.kind === "export" && exportBlock.config.format).toBe("html");
  });

  it("keeps unconfigured native edit drafts saveable and blocks execution until a fixed target is chosen", () => {
    const native = createWorkflowBlock("native-edit", "native", 1);
    if (native.kind !== "native-edit") throw new Error("Expected native edit");
    const value = { ...graph(), blocks: [native], edges: [] };
    expect(() => validateWorkflowGraphDocument(value)).not.toThrow();
    expect(workflowRunIssue(value)).toContain("choose a saved");
    native.config = { ...native.config, boardId: "canvas-2", placementId: "placement", artifactId: "poster", revisionId: "revision-2", intent: "Update title" };
    expect(workflowRunIssue(value)).toBeUndefined();
    expect(workflowConfigSummary(native)).toContain("revision-2");
  });

  it("connects compatible typed ports and rejects incompatible context", () => {
    const base = graph();
    const prompt = createWorkflowBlock("prompt", "prompt-1", 1);
    const review = createWorkflowBlock("review", "review-1", 2);
    const expanded = { ...base, blocks: [...base.blocks, prompt, review] };
    const connected = connectWorkflowGraph(expanded, {
      edgeId: "edge-1",
      sourceBlockId: "input-1",
      sourcePortId: "value",
      targetBlockId: "prompt-1",
      targetPortId: "context",
    });
    expect(connected.edges).toHaveLength(1);
    expect(() => connectWorkflowGraph(connected, {
      edgeId: "edge-2",
      sourceBlockId: "input-1",
      sourcePortId: "value",
      targetBlockId: "review-1",
      targetPortId: "artifact",
    })).toThrow(/cannot pass text/u);
  });

  it("removes incident edges and reports missing required inputs before Run", () => {
    const base = graph();
    const prototype = createWorkflowBlock("prototype", "prototype-1", 1);
    const connected = connectWorkflowGraph({ ...base, blocks: [...base.blocks, prototype] }, {
      edgeId: "edge-1",
      sourceBlockId: "input-1",
      sourcePortId: "value",
      targetBlockId: "prototype-1",
      targetPortId: "instructions",
    });
    expect(workflowRunIssue(connected)).toBeUndefined();
    const removed = removeWorkflowBlocks(connected, ["input-1"]);
    expect(removed.edges).toEqual([]);
    expect(workflowRunIssue(removed)).toMatch(/instructions must be connected/u);
  });

  it("uses the configured list limit for the item count when no items are supplied", () => {
    const list = createWorkflowBlock("list", "list-1", 1);
    if (list.kind !== "list") throw new Error("expected List block");
    expect(workflowConfigSummary(list)).toBe("Generate up to 10 items");
    expect(workflowConfigSummary({ ...list, config: { ...list.config, maxItems: 1 } })).toBe("Generate up to 1 item");
  });

  it("materializes durable List output into runnable Prompt and Research flows", () => {
    const list = createWorkflowBlock("list", "list-1", 1);
    const base = { ...graph(), blocks: [...graph().blocks, list] };
    const items = readWorkflowListItems({
      batchId: "run-1:list-1:1",
      providerId: "manual",
      mode: "manual",
      items: [
        { itemId: "item-1", context: { kind: "text", value: "Alpha" } },
        { itemId: "item-2", context: { kind: "text", value: "Beta" } },
      ],
    });
    expect(items).toEqual([
      { itemId: "item-1", text: "Alpha" },
      { itemId: "item-2", text: "Beta" },
    ]);
    expect(readWorkflowListItems({ items: [{ itemId: "item-1", context: { kind: "source-set", value: [] } }] })).toBeUndefined();

    for (const target of ["prompt", "research"] as const) {
      let id = 0;
      const expanded = expandWorkflowListItems(base, list.blockId, items!, target, (scope) => `${scope}-${++id}`);
      validateWorkflowGraphDocument(expanded.graph);
      expect(workflowRunIssue(expanded.graph)).toBeUndefined();
      expect(expanded.targetBlockIds).toHaveLength(2);
      expect(expanded.graph.blocks.filter((block) => block.kind === "input").map((block) => block.config.text)).toEqual([
        "Describe what to create",
        "Alpha",
        "Beta",
      ]);
      for (const targetBlockId of expanded.targetBlockIds) {
        const edge = expanded.graph.edges.find((candidate) => candidate.targetBlockId === targetBlockId);
        expect(edge?.targetPortId).toBe(target === "prompt" ? "context" : "query");
      }
    }
  });

  it("reads a durable Table and exports RFC 4180 CSV with source provenance", () => {
    const value = {
      tableId: "run-1:table-1:1",
      providerId: "aerial-local",
      mode: "live",
      webSearchUsed: true,
      columns: [
        { columnId: "column-1", label: "Company" },
        { columnId: "column-2", label: "Summary" },
      ],
      rows: [{
        rowId: "row-1",
        cells: [
          { columnId: "column-1", value: "Alpha, Inc." },
          { columnId: "column-2", value: "Says \"hello\"\nClearly" },
        ],
        sourceUrls: ["https://example.com/alpha"],
      }],
      sources: [{ url: "https://example.com/alpha", title: "Alpha evidence" }],
    };
    expect(readWorkflowTable(value)?.rows[0]?.values).toEqual(["Alpha, Inc.", "Says \"hello\"\nClearly"]);
    expect(workflowTableCsv(value)).toBe(
      "Company,Summary,Sources\r\n\"Alpha, Inc.\",\"Says \"\"hello\"\"\nClearly\",https://example.com/alpha",
    );
    expect(readWorkflowTable({ ...value, sources: [{ url: "javascript:alert(1)", title: "Unsafe" }] })).toBeUndefined();
    expect(workflowTableCsv({
      ...value,
      rows: [{
        ...value.rows[0],
        cells: [
          { columnId: "column-1", value: "=HYPERLINK(\"https://evil.test\")" },
          { columnId: "column-2", value: "  +1+1" },
        ],
      }],
    })).toBe(
      "Company,Summary,Sources\r\n\"'=HYPERLINK(\"\"https://evil.test\"\")\",'  +1+1,https://example.com/alpha",
    );
    const tableBlock = createWorkflowBlock("table", "table-1", 0);
    if (tableBlock.kind !== "table") throw new Error("Expected a Table block");
    expect(workflowConfigSummary({
      ...tableBlock,
      config: { prompt: "", columns: ["Company"], rows: [], maxRows: 1, webSearch: false },
    })).toBe("1 column · up to 1 row");
  });

  it("reads a durable Deep Research report with closed Web and document citations", () => {
    const value = {
      providerId: "aerial-local",
      mode: "live",
      plannerModelId: "planner-model",
      writerModelId: "writer-model",
      webSearchUsed: true,
      documentSearchUsed: true,
      search: {},
      plan: {
        title: "Plan",
        objective: "Compare products",
        steps: [{ stepId: "step-1", question: "What differs?" }],
      },
      steps: [{ stepId: "step-1", question: "What differs?", summary: "Durability differs.", findings: [], sourceUrls: [], sourceRefs: [] }],
      report: {
        title: "Comparison",
        executiveSummary: "Durable evidence is the key difference.",
        sections: [{
          heading: "Evidence",
          body: "Alpha persists citations.",
          sourceUrls: ["https://example.com/research"],
          sourceRefs: ["doc-1"],
        }],
        limitations: ["One public source."],
      },
      sources: {
        web: [{ url: "https://example.com/research", title: "Research guide" }],
        documents: [{
          sourceId: "doc-1",
          revisionId: "revision-1",
          kind: "file",
          title: "Internal brief",
          contentHash: `sha256:${"a".repeat(64)}`,
          inputCharacters: 100,
          processedCharacters: 100,
          truncated: false,
        }],
      },
    };
    const report = readWorkflowDeepResearch(value);
    expect(report?.report.sections[0]?.sourceUrls).toEqual(["https://example.com/research"]);
    expect(report?.sources.documents[0]?.title).toBe("Internal brief");
    expect(workflowDeepResearchMarkdown(value)).toContain("[Research guide](<https://example.com/research>)");
    expect(workflowDeepResearchMarkdown(value)).toContain("Internal document: Internal brief (source ID: doc-1)");
    expect(workflowDeepResearchMarkdown(value)).toContain("## Limitations");
    expect(readWorkflowDeepResearch({
      ...value,
      sources: { ...value.sources, web: [{ url: "javascript:alert(1)", title: "Unsafe" }] },
    })).toBeUndefined();
  });

  it("reads only closed protected HTML and ZIP deliverable metadata", () => {
    const value = {
      schemaVersion: 1,
      artifactId: "artifact-1",
      revisionId: "revision-1",
      format: "zip",
      url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.zip",
      previewUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
      downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.zip",
      filename: "workspace-react.zip",
      mediaType: "application/zip",
      sizeBytes: 42_000,
      contentHash: `sha256:${"a".repeat(64)}`,
      sourceContentHash: `sha256:${"b".repeat(64)}`,
      builderVersion: "canvas-ui-deliverable@1",
    };
    expect(readWorkflowDeliverable(value)).toMatchObject({ format: "zip", filename: "workspace-react.zip", sizeBytes: 42_000 });
    expect(readWorkflowDeliverable({ ...value, previewUrl: "https://attacker.example/preview.html" })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...value, filename: "../workspace.zip" })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...value, contentHash: `sha256:${"z".repeat(64)}` })).toBeUndefined();
    const pdf = {
      ...value,
      format: "pdf",
      url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pdf",
      downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pdf",
      filename: "workspace.pdf",
      mediaType: "application/pdf",
      builderVersion: "canvas-playwright-renderer@1",
      pageCount: 3,
      widthPx: 1_504,
      heightPx: 3_326,
    };
    expect(readWorkflowDeliverable(pdf)).toMatchObject({ format: "pdf", pageCount: 3, widthPx: 1_504 });
    expect(readWorkflowDeliverable({ ...pdf, pageCount: undefined })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...value, pageCount: 3 })).toBeUndefined();
    const pptx = {
      ...value,
      format: "pptx",
      url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pptx",
      downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pptx",
      filename: "workspace.pptx",
      mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      builderVersion: "canvas-ui-pptx@1",
      pageCount: 3,
      widthPx: 1_440,
      heightPx: 1_024,
    };
    expect(readWorkflowDeliverable(pptx)).toMatchObject({ format: "pptx", pageCount: 3, widthPx: 1_440 });
    expect(readWorkflowDeliverable({ ...pptx, mediaType: "application/zip" })).toBeUndefined();
    const docx = {
      ...value,
      format: "docx",
      url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.docx",
      downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.docx",
      filename: "workspace.docx",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      builderVersion: "canvas-ui-docx@1",
      sourcePageCount: 3,
      widthPx: 1_440,
      heightPx: 1_024,
    };
    expect(readWorkflowDeliverable(docx)).toMatchObject({ format: "docx", sourcePageCount: 3, widthPx: 1_440 });
    expect(readWorkflowDeliverable({ ...docx, pageCount: 3 })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...docx, downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pptx" })).toBeUndefined();
    const xlsx = {
      ...value,
      format: "xlsx",
      url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.xlsx",
      downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.xlsx",
      filename: "workspace.xlsx",
      mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      builderVersion: "canvas-ui-xlsx@1",
      sourcePageCount: 3,
      worksheetCount: 3,
      widthPx: 1_440,
      heightPx: 1_024,
    };
    expect(readWorkflowDeliverable(xlsx)).toMatchObject({ format: "xlsx", sourcePageCount: 3, worksheetCount: 3 });
    expect(readWorkflowDeliverable({ ...xlsx, worksheetCount: undefined })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...xlsx, pageCount: 3 })).toBeUndefined();

    const diagramSvg = {
      schemaVersion: 1,
      artifactId: "diag-1",
      revisionId: "diag-rev-1",
      format: "svg",
      url: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.svg",
      downloadUrl: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.svg",
      filename: "system-architecture.svg",
      mediaType: "image/svg+xml",
      sizeBytes: 1_840,
      contentHash: `sha256:${"c".repeat(64)}`,
      sourceContentHash: `sha256:${"d".repeat(64)}`,
      builderVersion: "canvas-diagram-svg@1",
      widthPx: 960,
      heightPx: 620,
    };
    expect(readWorkflowDeliverable(diagramSvg, "project-1")).toMatchObject({
      format: "svg",
      diagramDownload: "svg",
      filename: "system-architecture.svg",
      widthPx: 960,
      heightPx: 620,
    });
    expect(readWorkflowDeliverable(diagramSvg, "other-project")).toBeUndefined();

    const diagramPng = {
      ...diagramSvg,
      format: "png",
      url: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.png",
      downloadUrl: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.png",
      filename: "system-architecture.png",
      mediaType: "image/png",
      builderVersion: "canvas-librsvg-renderer@1",
      pageCount: 1,
    };
    expect(readWorkflowDeliverable(diagramPng, "project-1")).toMatchObject({
      format: "png",
      diagramDownload: "png",
      pageCount: 1,
      widthPx: 960,
      heightPx: 620,
    });

    const diagramJson = {
      schemaVersion: 1,
      artifactId: "diag-1",
      revisionId: "diag-rev-1",
      format: "json",
      url: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1",
      downloadUrl: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1",
      filename: "system-architecture.json",
      mediaType: "application/json",
      sizeBytes: 912,
      contentHash: `sha256:${"e".repeat(64)}`,
      sourceContentHash: `sha256:${"f".repeat(64)}`,
      builderVersion: "canvas-diagram-json@1",
    };
    expect(readWorkflowDeliverable(diagramJson, "project-1")).toMatchObject({
      format: "json",
      diagramDownload: "json",
      filename: "system-architecture.json",
    });
    expect(readWorkflowDeliverable({ ...diagramJson, url: "https://attacker.example/diag.json", downloadUrl: "https://attacker.example/diag.json" })).toBeUndefined();

    const imageExport = {
      schemaVersion: 1,
      artifactId: "image-1",
      revisionId: "image-rev-1",
      format: "webp",
      url: "/api/projects/project-1/image-assets/image-rev-1/content",
      downloadUrl: "/api/projects/project-1/image-assets/image-rev-1/content",
      filename: "image-image-rev-1.webp",
      mediaType: "image/webp",
      sizeBytes: 24_000,
      contentHash: `sha256:${"1".repeat(64)}`,
      sourceContentHash: `sha256:${"2".repeat(64)}`,
      builderVersion: "canvas-image-export@1",
      widthPx: 1024,
      heightPx: 768,
    };
    expect(readWorkflowDeliverable(imageExport, "project-1")).toMatchObject({
      format: "webp",
      previewUrl: "/api/projects/project-1/image-assets/image-rev-1/content",
      widthPx: 1024,
      heightPx: 768,
    });
    expect(readWorkflowDeliverable(imageExport, "other-project")).toBeUndefined();
  });

  it("reads native server exports with fixed provenance and project-scoped download URLs", () => {
    const value = { schemaVersion: 1, artifactId: "scene", revisionId: "saved-r1", format: "glb", exportId: "job-1",
      url: "/api/projects/project/artifact-exports/job-1/download", downloadUrl: "/api/projects/project/artifact-exports/job-1/download",
      filename: "scene.glb", mediaType: "model/gltf-binary", sizeBytes: 1200, contentHash: `sha256:${"a".repeat(64)}`, sourceContentHash: `sha256:${"b".repeat(64)}`,
      resourceManifestHash: `sha256:${"c".repeat(64)}`, optionsHash: `sha256:${"d".repeat(64)}`, rendererVersion: "native-renderer@1" };
    expect(readWorkflowDeliverable(value, "project")).toMatchObject({ nativeExportId: "job-1", revisionId: "saved-r1", format: "glb", builderVersion: "native-renderer@1" });
    expect(readWorkflowDeliverable(value, "project")?.previewUrl).toBeUndefined();
    expect(readWorkflowDeliverable(value, "other-project")).toBeUndefined();
    expect(readWorkflowDeliverable({ ...value, exportId: "another-job" })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...value, url: "https://attacker.example/file", downloadUrl: "https://attacker.example/file" })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...value, previewUrl: "/untrusted.html" })).toBeUndefined();
    expect(readWorkflowDeliverable({ ...value, format: "scene", filename: "model.scene.zip", mediaType: "application/zip" })).toMatchObject({ format: "scene" });
    expect(readWorkflowDeliverable({ ...value, format: "poster", filename: "design.poster", mediaType: "application/json" })).toMatchObject({ format: "poster" });
    expect(readWorkflowDeliverable({ ...value, format: "jpeg", filename: "design.jpg", mediaType: "image/jpeg" })).toMatchObject({ format: "jpeg" });
    expect(readWorkflowDeliverable({ ...value, format: "pdf", filename: "design.pdf", mediaType: "application/pdf", pageCount: 20 })).toMatchObject({ pageCount: 20 });
  });

  it("decodes closed Image result envelopes without accepting inline binary payloads", () => {
    const image = {
      schemaVersion: 1,
      artifactId: "image-1",
      revisionId: "image-revision-1",
      revisionNumber: 1,
      contentUrl: "/api/projects/project-1/image-assets/image-revision-1/content",
      mediaType: "image/png",
      width: 1024,
      height: 1024,
      sizeBytes: 1024,
      contentHash: `sha256:${"a".repeat(64)}`,
      providerId: "image-provider",
      modelId: "image-model",
      mode: "live",
      prompt: "Editorial workspace",
      recipe: { kind: "image", schemaVersion: 1, sourceBlobId: `sha256:${"b".repeat(64)}`, steps: [] },
      provenance: { schemaVersion: 1, source: "agent" },
      createdAt: NOW,
    };
    const decoded = readWorkflowImages(image);
    expect(decoded).toHaveLength(1);
    expect(decoded[0]).toMatchObject({ artifactId: image.artifactId, revisionId: image.revisionId, contentUrl: image.contentUrl });
    expect(decoded[0]).not.toHaveProperty("schemaVersion");
    expect(readWorkflowImages({ ...image, b64_json: "inline-binary" })).toEqual([]);
    expect(readWorkflowImages({ ...image, mediaType: "text/html" })).toEqual([]);
    expect(readWorkflowImages({ ...image, width: 6_145 })).toEqual([]);
  });

  it("reads a durable Browser result and rejects unsafe audit URLs", () => {
    const value = {
      providerId: "aerial-browser-custom-harness-v1",
      mode: "live",
      status: "confirmation_required",
      modelId: "browser-model",
      startUrl: "https://example.com/",
      finalUrl: "https://example.com/form",
      title: "Example form",
      readOnly: true,
      allowedDomains: ["example.com"],
      allowedActions: ["screenshot", "click", "type"],
      maxSteps: 12,
      stepsExecuted: 2,
      totalBytes: 100_000,
      summary: "Stopped before entering text.",
      visitedUrls: ["https://example.com/", "https://example.com/form"],
      audit: [{
        sequence: 1,
        at: "2026-08-01T00:00:00.000Z",
        action: "navigation",
        status: "executed",
        url: "https://example.com/",
        detail: "Opened example.com.",
        durationMs: 20,
      }],
      finalScreenshot: { sha256: `sha256:${"a".repeat(64)}`, bytes: 50_000 },
      pendingAction: { type: "type", reason: "Typing is disabled.", target: "input Search" },
    };
    expect(readWorkflowBrowser(value)?.pendingAction?.type).toBe("type");
    expect(readWorkflowBrowser({
      ...value,
      audit: [{ ...value.audit[0], url: "javascript:alert(1)" }],
    })).toBeUndefined();
    expect(readWorkflowBrowser({ ...value, status: "completed" })).toBeUndefined();
  });
});
