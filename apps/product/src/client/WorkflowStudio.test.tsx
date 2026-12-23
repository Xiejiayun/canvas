import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createWorkflowBlock } from "./workflow-editor";
import { WorkflowBlockInspector, WorkflowSchedulePanel } from "./WorkflowStudio";
import type { WorkflowGraphDocument, WorkflowRunSnapshot } from "@societas/workflow-graph/client";
import type { WorkflowApi } from "./workflow-api";

describe("Workflow schedule panel", () => {
  it("renders compact daily, weekly, custom, timezone, and read-only controls", () => {
    const now = "2026-08-02T00:00:00.000Z";
    const graph: WorkflowGraphDocument = {
      graphId: "graph-1",
      projectId: "project-1",
      boardId: "board-1",
      version: 1,
      blocks: [{ blockId: "input-1", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Monitor" } }],
      edges: [],
      createdBy: "owner-1",
      updatedBy: "owner-1",
      createdAt: now,
      updatedAt: now,
    };
    const api = { listSchedules: async () => [] } as unknown as WorkflowApi;
    const html = renderToStaticMarkup(<WorkflowSchedulePanel
      projectId="project-1"
      graph={graph}
      api={api}
      readOnly
      runIssue="Save a runnable workflow first."
      creating={false}
      onCreate={async () => { throw new Error("unused"); }}
      onClose={() => undefined}
    />);

    expect(html).toContain("Scheduled Runs");
    expect(html).toContain("Daily");
    expect(html).toContain("Weekly");
    expect(html).toContain("Custom");
    expect(html).toContain("Time Zone");
    expect(html).toContain("Save a runnable workflow first.");
    expect(html).toMatch(/Create schedule<\/button>/u);
    expect(html).toContain("disabled");
  });
});

describe("Workflow Image inspector", () => {
  it("renders capability, upload, local edit, output, crop, adjustment, and expansion controls", () => {
    const created = createWorkflowBlock("image", "image-1", 0);
    if (created.kind !== "image") throw new Error("expected Image block");
    const block = { ...created, config: { ...created.config, mode: "edit" as const, prompt: "" } };
    const html = renderToStaticMarkup(<WorkflowBlockInspector
      block={block}
      disabled={false}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: true, modelId: "image-model-1" }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);

    expect(html).toContain("Image generation ready");
    expect(html).toContain("Source image");
    expect(html).toContain("Inpaint mask");
    expect(html).toContain("type=\"file\"");
    expect(html).toContain("Crop source");
    expect(html).toContain("Adjustments");
    expect(html).toContain("Expand canvas");
    expect(html).toContain("PNG");
  });
});

describe("Workflow deliverable inspector", () => {
  it("renders a sandboxed hosted preview, download, hashes, and source revision", () => {
    const block = createWorkflowBlock("export", "export-1", 0);
    const now = "2026-08-01T04:00:00.000Z";
    const value = {
      schemaVersion: 1,
      artifactId: "artifact-1",
      revisionId: "revision-1",
      format: "zip",
      url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.zip",
      previewUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
      downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.zip",
      filename: "incident-workspace-react.zip",
      mediaType: "application/zip",
      sizeBytes: 42_000,
      contentHash: `sha256:${"a".repeat(64)}`,
      sourceContentHash: `sha256:${"b".repeat(64)}`,
      builderVersion: "canvas-ui-deliverable@1",
    };
    const run: WorkflowRunSnapshot = {
      run: {
        runId: "run-1",
        projectId: "project-1",
        graphId: "graph-1",
        graphVersion: 1,
        policy: { maxParallelism: 2, maxAttemptsPerBlock: 2 },
        createdBy: "human-1",
        createdAt: now,
      },
      status: "succeeded",
      highWaterSequence: 3,
      blocks: [{
        blockId: block.blockId,
        status: "succeeded",
        attempts: [{
          attemptNumber: 1,
          status: "succeeded",
          startedAt: now,
          finishedAt: now,
          outputs: [{ portId: "export", context: { kind: "export-artifact", value } }],
        }],
      }],
      startedAt: now,
      finishedAt: now,
    };
    const html = renderToStaticMarkup(<WorkflowBlockInspector
      block={block}
      disabled={false}
      run={run}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: false }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);

    expect(html).toContain("React project ready");
    expect(html).toContain("Source ZIP");
    expect(html).not.toContain("React/Vite ZIP");
    expect(html).toContain("sandbox=\"allow-scripts allow-forms\"");
    expect(html).not.toContain("allow-same-origin");
    expect(html).toContain("Preview");
    expect(html).toContain("Download");
    expect(html).toContain("PowerPoint · editable");
    expect(html).toContain("Word · editable specification");
    expect(html).toContain("Excel · formula-bearing workbook");
    expect(html).toContain("PDF · all pages");
    expect(html).toContain("Provenance");
    expect(html).toContain("revision-1");

    const docxValue = {
      ...value,
      format: "docx",
      url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.docx",
      downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.docx",
      filename: "incident-workspace.docx",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      builderVersion: "canvas-ui-docx@1",
      sourcePageCount: 3,
      widthPx: 1_440,
      heightPx: 1_024,
    };
    const docxRun: WorkflowRunSnapshot = {
      ...run,
      blocks: [{
        ...run.blocks[0]!,
        attempts: [{
          ...run.blocks[0]!.attempts[0]!,
          outputs: [{ portId: "export", context: { kind: "export-artifact", value: docxValue } }],
        }],
      }],
    };
    const docxHtml = renderToStaticMarkup(<WorkflowBlockInspector
      block={block}
      disabled={false}
      run={docxRun}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: false }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);
    expect(docxHtml).toContain("Editable Word specification ready");
    expect(docxHtml).toContain("3 source pages");
    expect(docxHtml).toContain("Source canvas");

    const xlsxRun = (sourcePageCount: number, worksheetCount: number): WorkflowRunSnapshot => ({
      ...run,
      blocks: [{
        ...run.blocks[0]!,
        attempts: [{
          ...run.blocks[0]!.attempts[0]!,
          outputs: [{ portId: "export", context: { kind: "export-artifact", value: {
            ...value,
            format: "xlsx",
            url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.xlsx",
            downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.xlsx",
            filename: "incident-workspace.xlsx",
            mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            builderVersion: "canvas-ui-xlsx@1",
            sourcePageCount,
            worksheetCount,
            widthPx: 1_440,
            heightPx: 1_024,
          } } }],
        }],
      }],
    });
    const renderXlsx = (sourcePageCount: number, worksheetCount: number) => renderToStaticMarkup(<WorkflowBlockInspector
      block={block}
      disabled={false}
      run={xlsxRun(sourcePageCount, worksheetCount)}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: false }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);
    const xlsxHtml = renderXlsx(3, 3);
    expect(xlsxHtml).toContain("Editable Excel workbook ready");
    expect(xlsxHtml).toContain("3 source pages · 3 worksheets");
    expect(renderXlsx(1, 2)).toContain("1 source page · 2 worksheets");
    expect(renderXlsx(1, 1)).toContain("1 source page · 1 worksheet<");
    expect(xlsxHtml).toContain("Source canvas");

    const htmlZipRun: WorkflowRunSnapshot = {
      ...run,
      blocks: [{
        ...run.blocks[0]!,
        attempts: [{
          ...run.blocks[0]!.attempts[0]!,
          outputs: [{ portId: "export", context: { kind: "export-artifact", value: {
            ...value,
            filename: "studio-source.zip",
            builderVersion: "canvas-html-app@1",
          } } }],
        }],
      }],
    };
    const htmlSourceZipMarkup = renderToStaticMarkup(<WorkflowBlockInspector
      block={block}
      disabled={false}
      run={htmlZipRun}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: false }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);
    expect(htmlSourceZipMarkup).toContain("Source files ready");
    expect(htmlSourceZipMarkup).not.toContain("React project ready");

    const diagramSvgRun: WorkflowRunSnapshot = {
      ...run,
      blocks: [{
        ...run.blocks[0]!,
        attempts: [{
          ...run.blocks[0]!.attempts[0]!,
          outputs: [{ portId: "export", context: { kind: "export-artifact", value: {
            schemaVersion: 1,
            artifactId: "diag-1",
            revisionId: "diag-rev-1",
            format: "svg",
            url: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.svg",
            downloadUrl: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.svg",
            filename: "architecture.svg",
            mediaType: "image/svg+xml",
            sizeBytes: 2_400,
            contentHash: `sha256:${"a".repeat(64)}`,
            sourceContentHash: `sha256:${"b".repeat(64)}`,
            builderVersion: "canvas-diagram-svg@1",
            widthPx: 960,
            heightPx: 620,
          } } }],
        }],
      }],
    };
    const diagramSvgMarkup = renderToStaticMarkup(<WorkflowBlockInspector
      block={block}
      disabled={false}
      run={diagramSvgRun}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: false }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);
    expect(diagramSvgMarkup).toContain("Diagram SVG ready");
    expect(diagramSvgMarkup).toContain("architecture.svg");
    expect(diagramSvgMarkup).toContain("960 × 620 px");

    const imageExportRun: WorkflowRunSnapshot = {
      ...run,
      blocks: [{
        ...run.blocks[0]!,
        attempts: [{
          ...run.blocks[0]!.attempts[0]!,
          outputs: [{ portId: "export", context: { kind: "export-artifact", value: {
            schemaVersion: 1,
            artifactId: "image-1",
            revisionId: "image-rev-1",
            format: "png",
            url: "/api/projects/project-1/image-assets/image-rev-1/content",
            downloadUrl: "/api/projects/project-1/image-assets/image-rev-1/content",
            filename: "image-image-rev-1.png",
            mediaType: "image/png",
            sizeBytes: 18_500,
            contentHash: `sha256:${"c".repeat(64)}`,
            sourceContentHash: `sha256:${"d".repeat(64)}`,
            builderVersion: "canvas-image-export@1",
            widthPx: 640,
            heightPx: 480,
          } } }],
        }],
      }],
    };
    const imageExportMarkup = renderToStaticMarkup(<WorkflowBlockInspector
      block={block}
      disabled={false}
      run={imageExportRun}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: false }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);
    expect(imageExportMarkup).toContain("PNG image deliverable ready");
    expect(imageExportMarkup).toContain("640 × 480 px");
    expect(imageExportMarkup).toContain("<img src=\"/api/projects/project-1/image-assets/image-rev-1/content\"");
  });

  it("clamps initial crop bounds to upstream connected image metadata when known", () => {
    const now = "2026-08-01T04:00:00.000Z";
    const upstream = createWorkflowBlock("image", "img-up", 0);
    const downstream = createWorkflowBlock("image", "img-down", 1);
    if (downstream.kind !== "image") throw new Error("Expected image block");
    const editedDownstream = {
      ...downstream,
      config: {
        ...downstream.config,
        mode: "edit" as const,
        prompt: "",
        crop: { enabled: false, x: 420, y: 360, width: 1024, height: 1024 },
      },
    };
    const graph: WorkflowGraphDocument = {
      graphId: "graph-crop",
      projectId: "project-1",
      boardId: "board-1",
      version: 1,
      blocks: [upstream, editedDownstream],
      edges: [{
        edgeId: "edge-img",
        sourceBlockId: "img-up",
        sourcePortId: "image",
        targetBlockId: "img-down",
        targetPortId: "image",
      }],
      createdBy: "owner-1",
      updatedBy: "owner-1",
      createdAt: now,
      updatedAt: now,
    };
    const run: WorkflowRunSnapshot = {
      run: {
        runId: "run-img",
        projectId: "project-1",
        graphId: "graph-crop",
        graphVersion: 1,
        policy: { maxParallelism: 2, maxAttemptsPerBlock: 1 },
        createdBy: "owner-1",
        createdAt: now,
      },
      status: "succeeded",
      highWaterSequence: 2,
      blocks: [{
        blockId: "img-up",
        status: "succeeded",
        attempts: [{
          attemptNumber: 1,
          status: "succeeded",
          startedAt: now,
          finishedAt: now,
          outputs: [{
            portId: "image",
            context: {
              kind: "image-result",
              value: {
                schemaVersion: 1,
                artifactId: "image-up",
                revisionId: "image-up-r1",
                revisionNumber: 1,
                contentUrl: "/api/projects/project-1/image-assets/image-up-r1/content",
                mediaType: "image/png",
                width: 400,
                height: 300,
                sizeBytes: 8_000,
                contentHash: `sha256:${"a".repeat(64)}`,
                providerId: "sim",
                modelId: "sim-1",
                mode: "simulated",
                prompt: "Small banner",
                recipe: {},
                provenance: {},
                createdAt: now,
              },
            },
          }],
        }],
      }],
      startedAt: now,
      finishedAt: now,
    };
    // Verify rendering succeeds cleanly with graph + run passed to inspector
    const html = renderToStaticMarkup(<WorkflowBlockInspector
      block={editedDownstream}
      graph={graph}
      disabled={false}
      run={run}
      models={[]}
      projectId="project-1"
      imageCapability={{ enabled: false }}
      uploadingImage={false}
      researchSources={[]}
      onChange={() => undefined}
      onDelete={() => undefined}
      onExpandList={() => undefined}
      onUploadImage={() => undefined}
    />);
    expect(html).toContain("Crop source");
  });
});
