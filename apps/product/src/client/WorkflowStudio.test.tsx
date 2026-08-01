import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createWorkflowBlock } from "./workflow-editor";
import { WorkflowBlockInspector } from "./WorkflowStudio";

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
