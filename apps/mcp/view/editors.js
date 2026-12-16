window.canvasEditors = ({ state, id, stamp, selected, call, placement, ref, target, mutate, afterWrite, available }) => {
  const { element, row, flash, button, field, input, select, area, dialog, close, submit, confirm, fields, buttons } = window.canvasControls;
  const host = window.canvasHost;
  const pretty = value => JSON.stringify(value, null, 2);
  const starter = '<!doctype html>\n<html lang="zh-CN">\n<head>\n  <meta charset="utf-8">\n  <title>Canvas</title>\n</head>\n<body>\n  <main>从这里开始创作</main>\n</body>\n</html>';
  const kinds = [["web", "Web 应用"], ["mobile", "移动应用"]];
  const native = [["diagram", "流程图"], ["poster", "海报"], ["scene", "3D 场景"], ["ui", "UI 示例模板"], ["blank", "空白文档"]];
  const read = source => call("get_resource_revision", source);
  function create() {
    dialog("新建作品");
    const title = input(); title.maxLength = 240; title.placeholder = "作品名称";
    const canCreateStarter = available("new_document") || available("create_document");
    const options = [...kinds, ...(canCreateStarter ? native : []), ["json", "导入 Canvas JSON"]];
    const choice = select(options);
    fields.append(field("名称", title), field("类型", choice));
    submit("下一步", async () => {
      const name = title.value.trim();
      if (!name) throw new Error("请输入名称。");
      if (kinds.some(([key]) => key === choice.value)) {
        appSource({ name, preset: choice.value, entrypoint: "index.html", files: [{ path: "index.html", content: starter }] });
      } else if (choice.value !== "json" && !available("new_document") && available("create_document")) {
        const { x, y } = placement();
        const created = await call("create_document", { boardId: state.board.id, ...stamp(), kind: choice.value, name, x, y });
        await afterWrite(created.placement.id, true);
      } else {
        const draft = choice.value === "json" ? { document: { name }, resources: [] }
          : await call("new_document", { kind: choice.value, name, artifactId: id() });
        jsonSource(draft.document, null, false);
      }
    });
  }
  async function edit(item) {
    const { artifact, revision } = await read(ref(item));
    const reason = artifact.headRevisionId !== item.artifactRevisionId ? "历史版本不可覆盖，可在版本面板分叉。"
      : state.readOnly || item.locked || revision.documentSupport !== "editable" ? "当前作品为只读。" : "";
    if (revision.document.kind === "html" && revision.documentSupport === "editable") appSource(revision.document, item, reason);
    else jsonSource(revision.document, item, reason);
  }
  function writeDocument(item, document, resources) {
    return item ? mutate({ operation: "save", target: target(item), expectedHeadRevisionId: item.artifactRevisionId, document, resources })
      : mutate({ operation: "create", placement: placement(), document, resources }, true);
  }
  function appSource(draft, item, reason) {
    dialog(item ? "应用源码" : "创建应用", true);
    const files = draft.files.map(file => ({ ...file }));
    const title = input(draft.name), entrypoint = input(draft.entrypoint);
    title.maxLength = 240; title.readOnly = entrypoint.readOnly = !!reason;
    const picker = select([]); picker.setAttribute("aria-label", "当前文件");
    const source = area("", "source"); source.readOnly = !!reason;
    source.setAttribute("aria-label", "应用源码");
    let index = Math.max(0, files.findIndex(file => file.path === draft.entrypoint));
    function showFile() {
      picker.replaceChildren(...files.map((file, position) => new Option(file.path, String(position))));
      picker.value = String(index);
      source.value = files[index].content;
    }
    source.oninput = () => { files[index].content = source.value; };
    picker.onchange = () => { index = Number(picker.value); showFile(); };
    showFile();
    const tabs = row(picker);
    if (!reason) {
      const path = input("", "text", false); path.placeholder = "例如 styles.css 或 pages/index.html"; path.maxLength = 240;
      tabs.append(field("新文件路径", path), button("添加文件", () => {
        const next = path.value.trim();
        if (!next || files.some(file => file.path === next)) throw new Error("请填写不重复的相对路径。");
        index = files.push({ path: next, content: "" }) - 1;
        path.value = ""; showFile();
      }, "soft"), button("移除文件", () => {
        if (files.length === 1 || files[index].path === entrypoint.value) throw new Error("请先选择其他入口文件。");
        files.splice(index, 1); index = 0; showFile();
      }, "danger"));
    }
    fields.append(row(field("名称", title), field("入口文件", entrypoint)), tabs, source);
    if (reason) { fields.append(element("p", reason)); return; }
    const request = stamp();
    submit(item ? "保存新版本" : "创建应用", async () => {
      const content = { name: title.value.trim(), entrypoint: entrypoint.value.trim(), files };
      if (!files.some(file => file.path === content.entrypoint)) throw new Error("入口文件不在文件列表内。");
      if (item) return writeDocument(item, { ...draft, ...content }, []);
      const { x, y } = placement();
      const created = await call("create_app", { boardId: state.board.id, ...request, ...content, preset: draft.preset, x, y });
      await afterWrite(created.placement.id, true);
    });
  }
  function refs(document) {
    const resources = document.kind === "poster" ? Object.values(document.content.resources)
      : document.kind === "scene" ? Object.values(document.content.scene.assets).map(asset => asset.blob) : [];
    return [...new Set(resources.map(resource => resource.hash))];
  }
  function jsonSource(draft, item, reason) {
    dialog(item ? "文档源码" : "创建文档", true);
    const code = area(pretty(draft), "source"); code.readOnly = !!reason;
    fields.append(field("Canvas 文档 JSON", code));
    if (reason) { fields.append(element("p", reason)); return; }
    const proofs = area(pretty(item ? refs(draft).map(hash => ({ hash, source: { kind: "revision", ...ref(item) } })) : []));
    const details = element("details");
    details.append(element("summary", "资源绑定与上传"), field("绑定数组（须与文档中的资源哈希一致）", proofs));
    const file = input("", "file", false);
    const info = element("pre"); info.hidden = true;
    details.append(field("图片、字体或 GLB（Poster: <=5 MiB image, <=4 MiB font, <=6 MiB total; Scene GLB: <=8 MiB）", file), button("上传并添加绑定", async () => {
      const asset = file.files[0];
      if (!asset || !asset.size || asset.size > 8 * 1024 * 1024) throw new Error("请选择不超过上限的文件（Poster: <=5 MiB image, <=4 MiB font, <=6 MiB total; Scene GLB: <=8 MiB）。");
      const resources = JSON.parse(proofs.value);
      const types = { glb: "model/gltf-binary", ttf: "font/ttf", otf: "font/otf", woff2: "font/woff2" };
      const mediaType = types[asset.name.split(".").at(-1).toLowerCase()] ?? asset.type;
      const uploaded = await call("upload_artifact_resource", { uploadId: id(), mediaType, dataBase64: encode(new Uint8Array(await asset.arrayBuffer())) });
      const hash = uploaded.resource.hash;
      proofs.value = pretty([...resources.filter(binding => binding.hash !== hash), { hash, source: { kind: "upload", uploadId: uploaded.uploadId } }]);
      info.textContent = `请在文档中引用以下资源：\n${pretty(uploaded.resource)}`;
      info.hidden = false;
    }, "soft"), info);
    fields.append(details);
    submit(item ? "保存新版本" : "创建文档", () => writeDocument(item, JSON.parse(code.value), JSON.parse(proofs.value)));
  }
  async function versions(item, artifactId = item.artifactId) {
    const source = item ? ref(item) : null;
    const current = item && await read(source);
    const canChange = item && !state.readOnly && !item.locked && current.artifact.documentSupport === "editable";
    dialog("不可变版本", true);
    async function more(cursor) {
      const page = await call("list_resource_revisions", { artifactId, ...(cursor ? { cursor } : {}) });
      buttons.replaceChildren();
      for (const entry of page.items) {
        const revisionId = entry.revisionId, pin = { artifactId, revisionId };
        const record = element("div", undefined, "record");
        record.append(element("strong", `v${entry.revisionNumber}${revisionId === source?.revisionId ? " · 当前放置" : ""}${revisionId === current?.artifact.headRevisionId ? " · 最新" : ""}`),
          element("small", `${new Date(entry.createdAt).toLocaleString()} · ${revisionId}`));
        const actions = row(button("查看", () => preview(pin), "soft"), button("导出", () => exportFile(pin)));
        if (state.board && !state.readOnly) {
          for (const operation of ["place", "fork"]) actions.append(button(operation === "place" ? "放置" : "分叉", () =>
            mutate({ operation, source: pin, placement: placement(item?.width, item?.height) }, true), "", undefined, !entry.capabilities?.[operation]));
        }
        if (canChange) {
          actions.append(button("固定此版", () => mutate({ operation: "pin", target: target(item), revisionId }), "", undefined,
            source.revisionId === revisionId || !entry.capabilities?.pin));
          actions.append(button("恢复为最新版", () => confirm("恢复为最新版？", `将以 v${entry.revisionNumber} 创建新的资源版本。其他位置仍固定原版本。`, "恢复", () =>
            mutate({ operation: "restore", target: target(item), expectedHeadRevisionId: current.artifact.headRevisionId, sourceRevisionId: revisionId })),
          "", undefined, current.artifact.headRevisionId === revisionId || entry.documentSupport !== "editable"));
        }
        record.append(actions); fields.append(record);
      }
      if (page.nextCursor) buttons.append(button("加载更早版本", () => more(page.nextCursor)));
    }
    await more();
  }
  function encode(bytes) {
    const parts = [];
    for (let offset = 0; offset < bytes.length; offset += 32768) parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
    return btoa(parts.join(""));
  }
  const decode = base64 => Uint8Array.from(atob(base64), character => character.charCodeAt(0));
  function jsonFile(value) {
    return { base64: encode(new TextEncoder().encode(pretty(value))), mediaType: "application/json", filename: "canvas.json" };
  }
  function exportedFile(output) {
    if (output.kind !== "inline") return output;
    const { filename, content, dataUrl } = output.value;
    if (output.format === "svg" && typeof content === "string") return { kind: "binary", filename, mediaType: "image/svg+xml", base64: encode(new TextEncoder().encode(content)) };
    if (output.format === "png" && dataUrl?.startsWith("data:image/png;base64,")) return { kind: "binary", filename, mediaType: "image/png", base64: dataUrl.slice(22) };
    return output;
  }
  async function download(output, format = "bin") {
    const value = exportedFile(output);
    const file = value.kind === "inline" ? jsonFile(value.value) : value;
    const filename = (file.filename || `canvas.${format}`).replace(/[^\p{L}\p{N}._-]/gu, "_");
    if (host.capabilities.downloadFile) {
      const result = await host.request("ui/download-file", { contents: [{ type: "resource", resource: {
        uri: `file:///${encodeURIComponent(filename)}`, mimeType: file.mediaType, blob: file.base64,
      } }] });
      if (result.isError) throw new Error("宿主未能保存文件。");
      return;
    }
    const link = element("a");
    link.href = URL.createObjectURL(new Blob([decode(file.base64)], { type: "application/octet-stream" }));
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    flash("若宿主禁止下载，请让 Agent 调用导出工具并保存返回的 base64 文件。");
  }
  async function thumbnail(source, options = {}) {
    const output = available("render_artifact") ? await call("render_artifact", { ...source, format: "png", asFile: true, options })
      : exportedFile(await call("get_artifact_export", { ...source, format: "png" }));
    if (output.kind !== "binary" || output.mediaType !== "image/png") throw new Error("此版本没有可用的 PNG 预览。");
    return output;
  }
  function nativeSelection(document) {
    const poster = document.kind === "poster";
    const scene = document.content.scene;
    const options = poster ? scene.pageOrder.map((key, index) => [key, scene.pages[key]?.name ?? `第 ${index + 1} 页`])
      : Object.entries(scene.views).map(([key, value]) => [key, value.name ?? key]);
    const choice = select(options, poster ? scene.pageOrder[0] : "default");
    fields.append(field(poster ? "页面（PDF 导出全部页面）" : "渲染视角", choice));
    return format => {
      if (poster && format === "pdf") return { pageIds: scene.pageOrder };
      if (poster && ["png", "jpeg", "svg"].includes(format)) return { pageId: choice.value };
      if (!poster && format === "png") return { viewId: choice.value, width: 1280, height: 800 };
      return {};
    };
  }
  async function nativeJob(source, format, options) {
    const job = await call("create_native_export", { ...source, format, options, idempotencyKey: id() });
    const exportId = job.exportId;
    function show(current) {
      dialog("项目导出任务");
      const labels = { queued: "排队中", running: "渲染中", succeeded: "导出完成", cancelled: "已取消", failed: "导出失败" };
      fields.append(element("strong", `${format.toUpperCase()} · ${labels[current.status]}`), element("pre", exportId),
        element("p", "关闭后任务仍保留。可在工具箱使用 get_native_export 和此 ID 查看进度。"));
      const update = method => async () => show(await call(method, { exportId }));
      if (current.failure) fields.append(element("p", current.failure.message));
      if (current.status === "succeeded") {
        buttons.append(button("下载", async () => download(await call("download_native_export", { exportId }), format), "primary", "save"));
      } else if (["failed", "cancelled"].includes(current.status)) {
        buttons.append(button("重试任务", update("retry_native_export"), "primary"));
      } else buttons.append(button("取消任务", update("cancel_native_export"), "danger"), button("刷新进度", update("get_native_export"), "primary", "refresh"));
    }
    show(job);
  }
  async function preview(source) {
    const { revision } = await read(source);
    const { kind, name } = revision.document;
    dialog(`预览 · ${name ?? source.artifactId}`, true);
    const format = kind === "html" || kind === "ui" ? "html" : kind === "diagram" ? "svg" : undefined;
    if (format && revision.documentSupport === "editable") {
      const output = exportedFile(await call("get_artifact_export", { ...source, format }));
      if (output.kind === "binary") {
        const view = element(format === "html" ? "iframe" : "img", undefined, "preview");
        view.title = "作品预览";
        if (format === "html") {
          view.setAttribute("sandbox", "allow-scripts");
          view.referrerPolicy = "no-referrer";
          view.srcdoc = new TextDecoder().decode(decode(output.base64));
        } else view.src = `data:image/svg+xml;base64,${output.base64}`;
        fields.append(view);
      } else fields.append(element("pre", pretty(output.value)));
    } else if (["scene", "poster"].includes(kind) && available("render_artifact") && revision.documentSupport === "editable") {
      const options = nativeSelection(revision.document);
      const image = element("img", undefined, "preview");
      image.alt = name;
      const refresh = async () => {
        const output = await thumbnail(source, options("png"));
        image.src = `data:image/png;base64,${output.base64}`;
      };
      fields.append(image); buttons.append(button("更新预览", refresh, "soft", "refresh"));
      await refresh();
    } else fields.append(element("p", "此类型展示文档数据。可导出源文件，或在项目模式中使用原生渲染任务。"), element("pre", pretty(revision.document)));
    buttons.append(button("导出", () => exportFile(source), "primary", "save"));
  }
  async function exportFile(source) {
    const { revision } = await read(source);
    const kind = revision.document.kind;
    const local = state.mode === "local";
    const native = kind === "poster" || kind === "scene";
    const formats = kind === "html" || kind === "ui" ? ["html", "zip", "png", "pdf", ...(kind === "ui" ? ["pptx", "docx", "xlsx"] : [])]
      : kind === "diagram" ? ["svg", "png", ...(local ? ["pdf"] : [])]
      : kind === "poster" ? ["poster", "png", "jpeg", "svg", "pdf"] : kind === "scene" ? ["scene", "stl", "png", "glb"] : [];
    dialog("导出版本");
    fields.append(element("strong", `${revision.document.name} · v${revision.revisionNumber}`));
    const choices = row();
    if (revision.documentSupport === "editable" && (!native || local || available("create_native_export"))) {
      const options = native ? nativeSelection(revision.document) : () => ({});
      if (native && !local) fields.append(element("p", "选择格式会在项目中创建导出任务。"));
      for (const format of formats) choices.append(button(format.toUpperCase(), async () => {
        if (native && !local) return nativeJob(source, format, options(format));
        const render = local && (["png", "jpeg", "pdf", "glb"].includes(format) || native && format === "svg");
        const tool = render ? "render_artifact" : native ? "export_native_source" : "get_artifact_export";
        await download(await call(tool, { ...source, format, ...(render ? { asFile: true, options: options(format) } : {}) }), format);
      }, "soft", "save"));
    }
    choices.append(button("文档 JSON", () => download(jsonFile(revision.document)), "soft", "save"));
    fields.append(choices);
  }
  function share(item) {
    dialog("交给你的 Agent");
    const context = { boardId: state.board.id, boardRevision: state.board.boardRevision,
      ...(item?.artifactId ? { target: target(item) } : item ? { elementId: item.id } : {}) };
    const details = area(pretty(context)); details.readOnly = true;
    fields.append(element("p", "只提供选中位置及版本标识。Agent 可用 get_canvas 和 get_resource_revision 读取最新内容。"), details);
    if (host.capabilities.updateModelContext) buttons.append(button("附加为上下文", async () => {
      const result = await host.request("ui/update-model-context", { content: [{ type: "text", text: `Canvas selection: ${pretty(context)}` }], structuredContent: context });
      if (result.isError) throw new Error("宿主未接受上下文。");
      close(); flash("已将选择附加到 Agent 上下文。");
    }, "soft"));
    if (host.capabilities.message) {
      const prompt = area(""); prompt.placeholder = "希望 Agent 怎样修改？";
      fields.append(field("给 Agent 的消息", prompt));
      buttons.append(button("发送消息", async () => {
        if (!prompt.value.trim()) throw new Error("请填写消息。");
        const result = await host.request("ui/message", { role: "user", content: [{ type: "text", text: `${prompt.value.trim()}\nCanvas selection: ${pretty(context)}` }] });
        if (result.isError) throw new Error("宿主未接受此消息。");
        close(); flash("已发送，Agent 完成后请刷新画布。");
      }, "primary", "agent"));
    }
    if (!buttons.childElementCount) fields.append(element("p", "此宿主不支持直接发送，请复制这些标识到对话中。"));
  }
  function toolbox(toolName, initial = {}) {
    dialog("工具箱", true);
    const tools = state.catalog.filter(tool => tool.name !== "open_canvas" && (!state.readOnly || tool.annotations.readOnlyHint));
    const choice = select(tools.map(tool => [tool.name, `${tool.name} · ${tool.title}`]), toolName);
    choice.setAttribute("aria-label", "选择工具");
    const description = element("p"), schema = element("details"), schemaText = element("pre");
    schema.append(element("summary", "参数定义"), schemaText);
    const args = area(""); args.rows = 6;
    const consent = input("", "checkbox", false), consentLabel = field("我已核对参数，确认执行此写入或外部操作。", consent);
    consentLabel.className = "check"; consentLabel.prepend(consent);
    const output = element("div");
    const execute = button("执行工具", async () => {
      const definition = tools[choice.selectedIndex];
      const input = JSON.parse(args.value);
      if (!definition.annotations.readOnlyHint && !consent.checked) throw new Error("请先确认写入操作。");
      consent.checked = false;
      output.replaceChildren();
      const data = await call(definition.name, input, (meta, content) => {
        for (const block of content) {
          if (block.type !== "image" || !["image/png", "image/jpeg"].includes(block.mimeType)) continue;
          const image = element("img", undefined, "preview");
          image.src = `data:${block.mimeType};base64,${block.data}`;
          image.alt = "渲染结果"; output.append(image);
        }
        if (definition.name === "create_webhook" && meta.signingSecret) {
          const secret = area(meta.signingSecret); secret.readOnly = true;
          const reveal = element("details");
          reveal.append(element("summary", "一次性签名密钥 · 请私下保存，不要发送给 Agent"), secret);
          output.append(reveal);
        }
      });
      if (data.kind === "binary") output.append(button(`下载 · ${data.sizeBytes} B`, () => download(data), "soft", "save"));
      else output.append(element("pre", pretty(data)));
      if (!definition.annotations.readOnlyHint) {
        output.append(element("p", "操作已提交。关闭工具箱后，请刷新画布查看新状态。"));
        execute.disabled = true;
      }
      output.scrollIntoView({ block: "nearest" });
    }, "primary");
    function prepare(seed = {}) {
      const definition = tools[choice.selectedIndex];
      description.textContent = definition.description;
      schemaText.textContent = pretty(definition.inputSchema);
      const current = selected();
      const defaults = { ...(current?.artifactId ? ref(current) : {}), boardId: state.board?.id, canvasId: id(),
        idempotencyKey: id(), mutationId: id(), uploadId: id(), clientTimestamp: new Date().toISOString(), ...seed };
      const values = {};
      for (const [key, schema] of Object.entries(definition.inputSchema.properties)) {
        if (defaults[key] !== undefined) values[key] = defaults[key];
        else if (definition.inputSchema.required?.includes(key)) values[key] = schema.enum?.[0] ??
          ({ number: 0, integer: schema.minimum ?? 0, object: {}, array: [], boolean: false }[schema.type] ?? "");
      }
      args.value = pretty(values);
      consent.checked = false; consentLabel.hidden = definition.annotations.readOnlyHint;
      output.replaceChildren(); execute.disabled = false;
    }
    args.oninput = () => { consent.checked = false; execute.disabled = false; };
    choice.onchange = () => prepare();
    fields.append(choice, description, schema, field("参数 JSON", args), consentLabel, execute, output);
    prepare(initial);
  }
  return { create, edit, versions, preview, thumbnail, exportFile, share, toolbox };
};
