window.canvasControls = (() => {
  const paths = {
    add: "M12 4v16M4 12h16", remove: "M4 12h16", close: "m6 6 12 12M6 18 18 6",
    delete: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
    refresh: "M20 11a8 8 0 1 0-2 6M20 4v7h-7", full: "M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6",
    fit: "M2 8V3h5m10 0h5v5m0 8v5h-5M7 21H2v-5M6 8h12v8H6z",
    undo: "m8 5-5 5 5 5m-5-5h11a7 7 0 0 1 7 7v2", redo: "m16 5 5 5-5 5m5-5H10a7 7 0 0 0-7 7v2",
    layers: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
    frame: "M8 3v18M16 3v18M3 8h18M3 16h18", tools: "M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M9 16v4",
    html: "m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18", ui: "M3 4h18v16H3zM3 9h18M9 9v11",
    diagram: "M8 3h8v5H8zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4",
    poster: "M4 2h16v20H4zM4 17l6-6 5 5 2-2 3 3M15 6h1v1h-1z", scene: "m12 2 9 5v10l-9 5-9-5V7zm-9 5 9 5 9-5m-9 5v10",
    blank: "M5 2h10l4 4v16H5zM14 2v5h5", agent: "m11 3 2.4 6.6L20 12l-6.6 2.4L11 21l-2.4-6.6L2 12l6.6-2.4zM19 2v5m-2.5-2.5h5",
    play: "M7 4v16l13-8z", save: "M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6",
    edit: "M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4", bookmark: "M6 3h12v18l-6-4-6 4z",
    lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3", unlock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0M12 14v3",
  };
  const byId = id => document.getElementById(id);
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const icon = name => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[name] ?? paths.blank);
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.75");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("fill", "none");
    svg.append(path);
    return svg;
  };
  const row = (...nodes) => {
    const group = element("div", undefined, "row");
    group.append(...nodes);
    return group;
  };
  const modal = byId("modal"), form = byId("form"), fields = byId("fields"), buttons = byId("buttons");
  const notice = byId("notice"), toast = byId("toast"), status = byId("state");
  let busy = false, timer;
  function flash(message) {
    clearTimeout(timer);
    toast.textContent = message;
    toast.hidden = false;
    timer = setTimeout(() => { toast.hidden = true; }, 6000);
  }
  toast.onclick = () => { toast.hidden = true; };
  function fail(error) {
    status.textContent = "操作未完成";
    if (modal.open) {
      notice.textContent = error.message;
      notice.hidden = false;
      notice.scrollIntoView({ block: "nearest" });
    } else flash(error.message);
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    notice.hidden = true;
    toast.hidden = true;
    status.textContent = "处理中…";
    form.inert = byId("workbench").inert = true;
    try {
      await action();
      status.textContent = "已连接";
    } catch (error) { fail(error); }
    finally { busy = form.inert = byId("workbench").inert = false; }
  }
  function button(label, action, className, glyph, disabled = false) {
    const control = element("button", label, className);
    control.type = "button";
    control.disabled = disabled;
    if (glyph) control.prepend(icon(glyph));
    control.onclick = () => run(action);
    return control;
  }
  function tool(glyph, label, action, disabled = false) {
    const control = button("", action, "icon", glyph, disabled);
    control.title = label;
    control.setAttribute("aria-label", label);
    return control;
  }
  function field(label, input) {
    const wrapper = element("label", label);
    wrapper.append(input);
    return wrapper;
  }
  function input(value = "", type = "text", required = true) {
    const control = element("input");
    control.type = type;
    control.value = value;
    control.required = required;
    return control;
  }
  function select(options, value) {
    const control = element("select");
    for (const [key, text] of options) control.add(new Option(text, key));
    if (value !== undefined) control.value = value;
    return control;
  }
  function area(value, className) {
    const control = element("textarea", undefined, className);
    control.spellcheck = false;
    control.value = value;
    return control;
  }
  function clear() { fields.replaceChildren(); buttons.replaceChildren(); notice.hidden = true; form.onkeydown = null; }
  form.onsubmit = event => event.preventDefault();
  function close() { modal.close(); clear(); }
  modal.oncancel = event => { event.preventDefault(); if (!busy) close(); };
  byId("close").onclick = () => { if (!busy) close(); };
  function dialog(title, wide = false) {
    clear();
    byId("heading").textContent = title;
    modal.classList.toggle("wide", wide);
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }
  function submit(label, action, danger = false) {
    const control = element("button", label, danger ? "danger soft" : "primary");
    control.type = "button";
    control.onclick = () => { if (form.reportValidity()) run(action); };
    buttons.append(button("取消", close), control);
    form.onkeydown = event => {
      if (event.key === "Enter" && !event.isComposing && event.target.matches('input[type="text"]')) {
        event.preventDefault(); control.click();
      }
    };
  }
  function confirm(title, detail, label, action) {
    dialog(title);
    fields.append(element("p", detail));
    submit(label, action, true);
  }
  return { byId, element, icon, row, flash, fail, run, button, tool, field, input, select, area, dialog, close, submit, confirm, fields, buttons, modal };
})();
