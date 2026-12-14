(() => {
  const host = window.canvasHost;
  const { byId, element, icon, row, flash, fail, run, button, tool, field, input, select, area, dialog, close, submit, confirm, fields } = window.canvasControls;
  const stage = byId("stage"), world = byId("world"), boards = byId("boards"), sidebar = byId("sidebar");
  const panel = byId("panel"), inspector = byId("inspector"), empty = byId("empty"), zoom = byId("zoom");
  const state = { canvases: [], catalog: [], library: [], tab: "layers", readOnly: true, selected: null, connected: false };
  const view = { left: 0, top: 0, scale: 1 };
  const small = matchMedia("(max-width: 650px)");
  const id = () => crypto.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, digit =>
    (Number(digit) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(digit) / 4)))).toString(16));
  const stamp = () => ({ mutationId: id(), clientTimestamp: new Date().toISOString() });
  const elements = () => Object.values(state.board?.elements ?? {});
  const selected = () => state.board?.elements[state.selected];
  const ref = item => ({ artifactId: item.artifactId, revisionId: item.artifactRevisionId });
  const thumbnails = new Map();
  const thumbnailKey = item => JSON.stringify(ref(item));
  const target = item => ({ placementId: item.id, ...ref(item), elementRevision: item.elementRevision });
  const resource = item => state.library.find(asset => asset.artifactId === item.artifactId);
  const kind = item => resource(item)?.kind ?? (item.type === "model3d" ? "scene" : item.type);
  const name = item => item.name ?? resource(item)?.name ?? item.artifactId ?? item.id;
  const available = toolName => state.catalog.some(definition => definition.name === toolName);
  function unpack(result) {
    const text = result?.content?.find(block => block.type === "text")?.text;
    if (result?.isError) {
      let message = result.structuredContent?.error?.message;
      if (!message && text) {
        try { message = JSON.parse(text).error?.message; }
        catch { message = text; }
      }
      throw new Error(message || "Canvas 操作失败，请检查权限或刷新后重试。");
    }
    return result.structuredContent ?? JSON.parse(text);
  }
  async function call(toolName, args = {}, metadata) {
    if (!state.connected) throw new Error("宿主未开放工具调用，请直接让 Agent 操作。");
    const definition = state.catalog.find(tool => tool.name === toolName);
    if (state.readOnly && definition && !definition.annotations.readOnlyHint) throw new Error("当前仅可读取。");
    const response = await host.request("tools/call", { name: toolName, arguments: args });
    const data = unpack(response);
    if (metadata) metadata(response._meta ?? {}, response.content ?? []);
    return data;
  }
  function position(item) {
    const parent = state.board.elements[item.parentId];
    return { x: item.transform.x + (parent?.transform.x ?? 0), y: item.transform.y + (parent?.transform.y ?? 0) };
  }
  function bounds(items) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const item of items) {
      const point = position(item);
      left = Math.min(left, point.x); top = Math.min(top, point.y);
      right = Math.max(right, point.x + (item.width ?? 300)); bottom = Math.max(bottom, point.y + (item.height ?? 180));
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  }
  function placement(width = 960, height = 620) {
    const items = elements(), box = bounds(items);
    return { placementId: id(), x: items.length ? box.x + box.width + 100 : 0, y: items.length ? box.y : 0, width, height };
  }
  async function load(boardId, focus = null, reset = true, snapshot) {
    const { canvases } = snapshot ?? await call("list_canvases");
    const active = boardId ?? canvases[0]?.canvasId;
    const current = snapshot ?? (active ? await call("get_canvas", { boardId: active }) : {});
    state.canvases = canvases;
    state.board = current.board;
    state.selected = current.board?.elements[focus] ? focus : null;
    state.library = []; state.cursor = undefined; state.history = undefined;
    if (reset) state.tab = "layers";
    if (state.connected) {
      const results = await Promise.allSettled([loadLibrary(), ...(active ? [loadHistory()] : [])]);
      const failed = results.filter(result => result.status === "rejected");
      if (failed.length) flash(failed.map(result => result.reason.message).join(" · "));
    }
    render();
    if (reset) fit();
  }
  async function loadLibrary(cursor) {
    const page = await call("list_resources", { limit: 50, ...(cursor ? { cursor } : {}) });
    state.library = cursor ? state.library.concat(page.items) : page.items;
    state.cursor = page.nextCursor;
  }
  async function loadHistory(beforeSequence) {
    const page = await call("list_board_history", { boardId: state.board.id, ...(beforeSequence ? { beforeSequence } : {}) });
    if (beforeSequence) page.entries = state.history.entries.concat(page.entries);
    state.history = page;
  }
  async function afterWrite(focus = state.selected, reset = false, boardId = state.board?.id) {
    close();
    sidebar.classList.remove("open");
    try { await load(boardId, focus, reset); }
    catch (error) { throw new Error(`已提交，刷新失败，请勿重复操作。${error.message}`); }
  }
  async function mutate(change, reset = false) {
    const output = await call("mutate_artifact", { boardId: state.board.id, mutation: { ...stamp(), ...change } });
    await afterWrite(output.placement?.id ?? null, reset);
  }
  async function organize(change, reset = false) {
    const output = await call("organize_canvas", { boardId: state.board.id, change: {
      idempotencyKey: id(), expectedBoardRevision: state.board.boardRevision, clientTimestamp: new Date().toISOString(), ...change,
    } });
    await afterWrite(change.elementId ?? output.organization?.frameId ?? change.frameId, reset);
  }
  async function compensate(entry) {
    const { originalTransactionId, expectedTransactionId, nextAction: action } = entry;
    await call("mutate_board_history", { boardId: state.board.id, action, mutationId: id(), originalTransactionId, expectedTransactionId });
    await afterWrite();
  }
  const editor = window.canvasEditors({ state, id, stamp, selected, call, placement, ref, target, mutate, afterWrite, available });
  async function thumbnail(item) {
    const key = thumbnailKey(item);
    if (!thumbnails.delete(key)) {
      const file = await editor.thumbnail(ref(item));
      const image = new Image();
      image.src = `data:image/png;base64,${file.base64}`;
      await image.decode();
      const surface = element("canvas");
      const scale = Math.min(1, 800 / Math.max(image.naturalWidth, image.naturalHeight));
      surface.width = Math.max(1, Math.round(image.naturalWidth * scale));
      surface.height = Math.max(1, Math.round(image.naturalHeight * scale));
      surface.getContext("2d").drawImage(image, 0, 0, surface.width, surface.height);
      if (thumbnails.size >= 12) thumbnails.delete(thumbnails.keys().next().value);
      thumbnails.set(key, surface.toDataURL());
    }
    draw(); inspect(item);
  }
  function createBoard() {
    dialog("新建画布");
    const title = input(), intent = area("");
    title.maxLength = 240; title.placeholder = "例如：产品原型";
    intent.maxLength = 20000;
    fields.append(field("画布名称", title), field("创作目标（可选）", intent));
    const canvasId = id();
    submit("创建画布", async () => {
      await call("create_canvas", { canvasId, title: title.value, intent: intent.value });
      await afterWrite(null, true, canvasId);
    });
  }
  function deleteBoard() {
    const boardId = state.board.id;
    confirm("删除画布？", `将删除「${boards.selectedOptions[0].text}」及其中的布局。画布历史无法撤销此操作。`, "确认删除", async () => {
      await call("delete_canvas", { boardId, confirm: true });
      await afterWrite(null, true, null);
    });
  }
  function makeFrame() {
    dialog("将作品编组为画框");
    const title = input("新画框");
    title.maxLength = 120;
    fields.append(field("画框名称", title), element("p", "选择 1–32 个未编组且未锁定的作品。"));
    const choices = eligible().map(item => {
      const check = input(item.id, "checkbox", false);
      check.checked = item.id === state.selected;
      const label = field(name(item), check);
      label.className = "check"; label.prepend(check); fields.append(label);
      return { item, check };
    });
    submit("创建画框", async () => {
      const items = choices.filter(choice => choice.check.checked).map(choice => choice.item);
      if (!items.length || items.length > 32) throw new Error("请选择 1–32 个作品。");
      const box = bounds(items);
      const frame = { x: box.x - 54, y: box.y - 84, width: Math.max(box.width + 108, 240), height: Math.max(box.height + 138, 120) };
      await organize({ action: "create_frame", name: title.value, frame,
        children: items.map(item => ({ elementId: item.id, x: item.transform.x - frame.x, y: item.transform.y - frame.y })) }, true);
    });
  }
  function eligible() { return elements().filter(item => item.artifactId && !item.parentId && !item.locked); }
  function frameControls(item) {
    const frameId = item.id;
    const change = fields => organize({ action: "update_frame", frameId, fields });
    inspector.append(row(button("重命名", () => {
      dialog("重命名画框");
      const title = input(item.name); title.maxLength = 120;
      fields.append(field("画框名称", title));
      submit("保存", () => change({ name: title.value }));
    }), button(item.collapsed ? "展开" : "折叠", () => change({ collapsed: !item.collapsed })),
    button(item.bookmarked ? "取消收藏" : "收藏", () => change({ bookmarked: !item.bookmarked }))),
    button("解散画框", () => confirm("解散画框？", "子作品将保留在原位置。", "解散", () => organize({ action: "delete_frame", frameId,
      children: (state.board.orderByParent[frameId] ?? []).map(elementId => ({ elementId, ...position(state.board.elements[elementId]) })) }, true)), "danger"));
  }
  function moveToFrame(item) {
    const frames = elements().filter(value => value.type === "frame" && !value.collapsed);
    dialog("移至画框");
    const parent = select([["", "画布顶层"], ...frames.map(frame => [frame.id, name(frame)])], item.parentId ?? "");
    fields.append(field("目标位置", parent));
    submit("移动", () => {
      const frameId = parent.value, frame = state.board.elements[frameId];
      return organize({ action: "move_element", elementId: item.id, ...(frame ? {
        frameId, x: 48, y: 80, frameWidth: Math.max(frame.width, item.width + 96), frameHeight: Math.max(frame.height, item.height + 128),
      } : position(item)) }, true);
    });
  }
  function inspect(item) {
    inspector.replaceChildren();
    if (!item) return;
    const isFrame = item.type === "frame";
    const title = element("h3", name(item), "ellipsis"); title.title = title.textContent;
    inspector.append(row(title, tool("close", "取消选择", () => choose(null))),
      element("small", `${String(kind(item)).toUpperCase()}  ·  ${Math.round(item.width)} × ${Math.round(item.height)}`));
    if (!state.connected || (!isFrame && !item.artifactId)) return;
    const canWrite = !state.readOnly && !item.locked;
    if (canWrite) {
      const dimensions = element("div", undefined, "dimensions");
      const inputs = {};
      for (const key of isFrame ? ["x", "y"] : ["x", "y", "width", "height"]) {
        const control = input(item.transform[key] ?? item[key], "number");
        control.step = "any";
        if (key === "width" || key === "height") control.min = "1";
        dimensions.append(field(key[0].toUpperCase(), control));
        inputs[key] = control;
      }
      inspector.append(dimensions, button("应用布局", () => {
        if (!Object.values(inputs).every(control => control.reportValidity())) return;
        const patch = Object.fromEntries(Object.entries(inputs).map(([key, control]) => [key, control.valueAsNumber]));
        return isFrame ? organize({ action: "move_frame", frameId: item.id, ...patch }) : mutate({ operation: "update", target: target(item), patch });
      }, "soft"));
    }
    if (isFrame) { if (canWrite) frameControls(item); return; }
    const update = patch => mutate({ operation: "update", target: target(item), patch });
    inspector.append(row(button("预览", () => editor.preview(ref(item)), "primary", "play"),
      button(canWrite ? "编辑" : "源码", () => editor.edit(item), "soft", "edit"),
      tool("save", "导出", () => editor.exportFile(ref(item)))),
    row(button("版本", () => editor.versions(item)), button("交给 Agent", () => editor.share(item), "", "agent")));
    if (kind(item) !== "blank" && (available("render_artifact") || ["ui", "html", "diagram"].includes(kind(item)))) {
      const controls = row(button(thumbnails.has(thumbnailKey(item)) ? "隐藏缩略图" : "生成缩略图", () => thumbnail(item)));
      if (kind(item) === "html" && available("inspect_app")) controls.append(button("测试交互", () => editor.toolbox("inspect_app", { ...ref(item), probes: [] })));
      inspector.append(controls);
    }
    if (!state.readOnly) inspector.append(row(
      tool(item.locked ? "unlock" : "lock", item.locked ? "解锁" : "锁定", () => update({ locked: !item.locked })),
      tool("bookmark", item.bookmarked ? "取消收藏" : "收藏", () => update({ bookmarked: !item.bookmarked }), item.locked),
      button("移至画框", () => moveToFrame(item), "", undefined, !canWrite || !elements().some(value => value.type === "frame")),
      tool("delete", "移除作品", () => confirm("移除作品？", "只移除此处的放置，资源和版本仍会保留。", "移除", () => mutate({ operation: "remove", target: target(item) })), item.locked)));
  }
  function choose(item) {
    state.selected = item?.id ?? null;
    sidebar.classList.remove("open");
    renderPanel(); inspect(item);
    if (small.matches) fit(item ? [item] : ordered()); else draw();
  }
  function ordered() {
    const order = state.board?.orderByParent;
    const items = state.board?.elements;
    return (order?.root ?? []).flatMap(key => [items[key], ...(items[key]?.collapsed ? [] : (order[key] ?? []).map(child => items[child]))]).filter(Boolean);
  }
  function renderPanel() {
    panel.replaceChildren();
    document.querySelectorAll("[data-tab]").forEach(tab => tab.setAttribute("aria-pressed", String(tab.dataset.tab === state.tab)));
    if (state.tab === "layers") {
      const items = ordered();
      if (!items.length) panel.append(element("p", "画布上还没有作品。"));
      for (const item of items) {
        const control = button("", () => { choose(item); fit([item]); }, `item${item.id === state.selected ? " active" : ""}${item.parentId ? " child" : ""}`, kind(item));
        const label = element("span");
        label.append(element("span", name(item), "ellipsis"), element("small", `${kind(item)}${item.bookmarked ? " · 已收藏" : ""}${item.locked ? " · 已锁定" : ""}`));
        control.title = name(item); control.append(label); panel.append(control);
      }
    } else if (state.tab === "library") {
      if (!state.library.length) panel.append(element("p", "暂无可用资源。"));
      for (const asset of state.library) {
        const source = { artifactId: asset.artifactId, revisionId: asset.headRevisionId };
        const record = element("div", undefined, "record");
        record.append(element("strong", asset.name), element("small", `${asset.kind} · v${asset.revisionNumber} · ${asset.placements.length} 个位置`),
          row(button("查看", () => editor.preview(source)), button("版本", () => editor.versions(null, asset.artifactId))));
        if (state.board && !state.readOnly) record.append(row(...["place", "fork"].map(operation =>
          button(operation === "place" ? "放置" : "分叉", () => mutate({ operation, source, placement: placement() }, true), "soft", undefined, !asset.capabilities[operation]))));
        panel.append(record);
      }
      if (state.cursor) panel.append(button("加载更多", async () => { await loadLibrary(state.cursor); renderPanel(); draw(); }));
    } else {
      if (!state.history?.entries.length) panel.append(element("p", "暂无画布操作记录。"));
      for (const entry of state.history?.entries ?? []) {
        const record = element("div", undefined, "record");
        record.append(element("strong", `#${entry.lastActionSequence} · ${entry.operationTypes.join(", ")}`), element("small", new Date(entry.acceptedAt).toLocaleString()));
        if (!state.readOnly) record.append(button(entry.nextAction === "undo" ? "撤销" : "重做", () => compensate(entry), "soft", entry.nextAction, !entry.available));
        if (entry.unavailableReason) record.append(element("small", entry.unavailableReason));
        panel.append(record);
      }
      if (state.history?.nextBeforeSequence) panel.append(button("更早的历史", async () => { await loadHistory(state.history.nextBeforeSequence); renderPanel(); }));
    }
  }
  function draw() {
    world.replaceChildren();
    const items = ordered();
    empty.hidden = items.length > 0;
    if (!items.length) {
      empty.replaceChildren(icon("layers"), element("h2", state.board ? "从第一件作品开始" : "创建你的第一张画布"),
        element("p", !state.connected ? "当前宿主仅支持快照，请直接让 Agent 操作。" : state.readOnly ? "当前工作区为只读。" :
          state.board ? "用自己的 Agent 生成应用，或在这里编写源码。" : "把原型、图表和设计放在同一张画布上。"));
      if (!state.readOnly) empty.append(button(state.board ? "新建作品" : "新建画布", state.board ? editor.create : createBoard, "primary", "add"));
    }
    for (const item of items) {
      const frame = item.type === "frame", point = position(item);
      const node = element("div", undefined, frame ? "node frame" : "node");
      node.dataset.id = item.id;
      node.setAttribute("aria-label", name(item));
      node.setAttribute("role", "button"); node.tabIndex = 0;
      node.setAttribute("aria-pressed", String(item.id === state.selected));
      node.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(item); }
      };
      Object.assign(node.style, {
        left: `${point.x * view.scale}px`, top: `${point.y * view.scale}px`,
        width: `${Math.max(8, (item.width ?? 300) * view.scale)}px`, height: `${Math.max(8, (item.height ?? 180) * view.scale)}px`,
      });
      node.append(element("span", `${item.bookmarked ? "★ " : ""}${name(item)}`, "node-title"));
      if (!frame || item.collapsed) {
        const glyph = element("div", undefined, "glyph");
        const snapshot = item.artifactId && thumbnails.get(thumbnailKey(item));
        if (snapshot) {
          const image = element("img");
          image.src = snapshot; image.alt = name(item); image.draggable = false;
          glyph.append(image);
        } else glyph.append(icon(kind(item)), element("span", name(item), "ellipsis"), element("small", frame ? "已折叠" : `${kind(item).toUpperCase()}  ·  ${item.width} × ${item.height}`));
        node.append(glyph);
      }
      if (item.id === state.selected && item.artifactId && !item.locked && !state.readOnly) node.append(element("div", undefined, "grip"));
      world.append(node);
    }
    world.style.transform = `translate(${view.left}px, ${view.top}px)`;
    stage.style.backgroundPosition = `${view.left}px ${view.top}px`;
    zoom.replaceChildren(tool("remove", "缩小", () => magnify(.8)), button(`${Math.round(view.scale * 100)}%`, () => magnify(1 / view.scale), "percentage"),
      tool("add", "放大", () => magnify(1.25)), element("span", "", "divider"), tool("fit", "适应画布", () => fit()));
  }
  function fit(items = ordered()) {
    const width = Math.max(80, stage.clientWidth - (state.selected && !small.matches ? 230 : 0));
    const height = stage.clientHeight - (state.selected && small.matches ? inspector.offsetHeight : 0);
    if (!items.length) Object.assign(view, { scale: 1, left: 0, top: 0 });
    else {
      const box = bounds(items);
      view.scale = Math.max(.01, Math.min(1, (width - 64) / box.width, (height - 172) / box.height));
      view.left = (width - box.width * view.scale) / 2 - box.x * view.scale;
      view.top = (height - box.height * view.scale) / 2 - box.y * view.scale + 18;
    }
    draw();
  }
  function magnify(factor, anchorX = stage.clientWidth / 2, anchorY = stage.clientHeight / 2) {
    const scale = Math.min(4, Math.max(.01, view.scale * factor));
    view.left = anchorX - (anchorX - view.left) * scale / view.scale;
    view.top = anchorY - (anchorY - view.top) * scale / view.scale;
    view.scale = scale; draw();
  }
  stage.addEventListener("wheel", event => {
    if (event.target.closest("#inspector, .bar")) return;
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    magnify(Math.exp(-event.deltaY / 600), event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });
  let drag;
  stage.onpointerdown = event => {
    if (event.button !== 0 || drag || event.target.closest("#inspector, .bar, button")) return;
    const node = event.target.closest(".node");
    const item = node && state.board.elements[node.dataset.id];
    const resize = event.target.classList.contains("grip");
    stage.setPointerCapture(event.pointerId);
    drag = { node, item, resize, startX: event.clientX, startY: event.clientY, pointer: event.pointerId, ...view };
  };
  stage.onpointermove = event => {
    if (event.pointerId !== drag?.pointer) return;
    const { item, node, resize, left, top, startX, startY, scale } = drag;
    const shiftX = event.clientX - startX, shiftY = event.clientY - startY;
    if (!drag.moved && Math.hypot(shiftX, shiftY) < 4) return;
    drag.moved = true;
    if (!item) {
      view.left = left + shiftX; view.top = top + shiftY;
      world.style.transform = `translate(${view.left}px, ${view.top}px)`;
      stage.style.backgroundPosition = `${view.left}px ${view.top}px`;
    } else if (!state.readOnly && !item.locked && (item.type === "frame" || item.artifactId)) {
      if (resize) {
        drag.patch = { width: Math.max(1, Math.round(item.width + shiftX / scale)), height: Math.max(1, Math.round(item.height + shiftY / scale)) };
        node.style.width = `${drag.patch.width * scale}px`;
        node.style.height = `${drag.patch.height * scale}px`;
      } else {
        drag.patch = { x: Math.round(item.transform.x + shiftX / scale), y: Math.round(item.transform.y + shiftY / scale) };
        node.style.transform = `translate(${shiftX}px, ${shiftY}px)`;
        if (item.type === "frame") for (const child of world.children) {
          if (state.board.elements[child.dataset.id].parentId === item.id) child.style.transform = node.style.transform;
        }
      }
    }
  };
  stage.onpointercancel = () => { drag = undefined; draw(); };
  stage.onpointerup = event => {
    if (event.pointerId !== drag?.pointer) return;
    const { item, patch, moved } = drag;
    drag = undefined;
    if (!patch) { if (!moved) choose(item); return; }
    run(async () => {
      try {
        if (item.type === "frame") await organize({ action: "move_frame", frameId: item.id, ...patch });
        else await mutate({ operation: "update", target: target(item), patch });
      } finally { draw(); }
    });
  };
  function render() {
    boards.replaceChildren(...state.canvases.map(canvas => new Option(canvas.title, canvas.canvasId)));
    if (!state.canvases.length) boards.add(new Option("未选择画布", ""));
    boards.value = state.board?.id ?? "";
    boards.disabled = !state.connected || !state.canvases.length;
    const readOnly = state.readOnly;
    const actions = byId("boardActions");
    actions.replaceChildren();
    if (!readOnly) actions.append(tool("add", "新建画布", createBoard), tool("delete", "删除画布", deleteBoard, !state.board));
    byId("mode").textContent = `${state.mode === "local" ? "本地" : "项目"}${readOnly ? " · 只读" : ""}`;
    byId("stats").textContent = state.board ? `${elements().length} 个图层 · 修订 ${state.board.boardRevision}` : "";
    const tools = byId("tools");
    tools.replaceChildren();
    if (small.matches) tools.append(tool("layers", "侧栏", () => sidebar.classList.toggle("open")));
    if (state.board && !readOnly) {
      tools.append(button("新建作品", editor.create, "primary", "add"), tool("frame", "创建画框", makeFrame, !eligible().length), element("span", "", "divider"),
        tool("undo", "撤销", () => compensate(state.history.nextUndo), !state.history?.nextUndo?.available),
        tool("redo", "重做", () => compensate(state.history.nextRedo), !state.history?.nextRedo?.available));
    }
    byId("utility").replaceChildren(button("工具箱", () => editor.toolbox(), "", "tools", !state.connected || !state.catalog.length),
      button("Agent", () => editor.share(selected()), "", "agent", !state.board));
    renderPanel(); draw(); inspect(selected()); renderHost();
  }
  function renderHost() {
    const { theme, displayMode, availableDisplayModes, containerDimensions } = host.context;
    document.documentElement.dataset.theme = theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const height = containerDimensions?.height ?? Math.min(650, containerDimensions?.maxHeight ?? 650);
    byId("shell").style.setProperty("--height", displayMode === "fullscreen" ? "100dvh" : `${height}px`);
    const actions = byId("hostActions");
    actions.replaceChildren(tool("refresh", "刷新", () => load(state.board?.id, state.selected, false), !state.connected));
    const mode = displayMode === "fullscreen" ? "inline" : "fullscreen";
    if (availableDisplayModes?.includes(mode)) actions.append(tool("full", mode === "inline" ? "退出全屏" : "全屏", async () => {
      const response = await host.request("ui/request-display-mode", { mode });
      host.context.displayMode = response.mode;
      renderHost(); fit();
    }));
  }
  boards.onchange = () => run(async () => {
    try { await load(boards.value); }
    finally { boards.value = state.board?.id ?? ""; }
  });
  document.querySelectorAll("[data-tab]").forEach(tab => {
    tab.onclick = () => { state.tab = tab.dataset.tab; renderPanel(); panel.scrollTop = 0; };
  });
  document.addEventListener("pointerdown", event => {
    if (!event.target.closest("aside, #tools")) sidebar.classList.remove("open");
  });
  document.addEventListener("keydown", event => {
    if (byId("modal").open || byId("workbench").inert || event.target.closest("input, textarea, select")) return;
    if (event.key === "Escape") choose(null);
    if (!state.readOnly && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      const entry = event.shiftKey ? state.history?.nextRedo : state.history?.nextUndo;
      if (entry?.available) run(() => compensate(entry));
    }
  });
  small.onchange = () => { if (state.mode) { render(); fit(); } };
  const resize = new ResizeObserver(() => { if (state.mode && !drag) fit(); });
  resize.observe(stage);
  function disconnected(error) {
    byId("state").textContent = "连接未完成";
    empty.replaceChildren(icon("layers"), element("h2", "未能打开 Canvas"), element("p", error.message));
    fail(error);
  }
  host.start({
    onContext: renderHost, onError: disconnected,
    onClose() { resize.disconnect(); thumbnails.clear(); close(); byId("shell").replaceChildren(); },
    onResult(result) {
      let snapshot;
      try { snapshot = unpack(result); }
      catch (error) { disconnected(error); return; }
      state.catalog = result._meta?.tools ?? [];
      state.connected = !!host.capabilities.serverTools;
      state.mode = snapshot.mode;
      state.readOnly = snapshot.readOnly || !state.connected;
      run(() => load(snapshot.boardId, null, true, snapshot));
    },
  }).catch(disconnected);
})();
