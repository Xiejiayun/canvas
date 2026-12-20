/** Trusted, dependency-free source. The same bytes power Preview, HTML and the exported React host. */
export const UI_PROTOTYPE_RUNTIME_SOURCE = String.raw`
export function mountUiPrototype(root, prototype, options = {}) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const previewHost = options.syncPreviewScreen === true && win.parent !== win ? win.parent : undefined;
  const responsive = prototype.experience?.layout === "responsive";
  const initialState = prototype.experience?.initialState || {};
  const state = Object.assign(Object.create(null), initialState);
  const errors = new Map();
  const history = [];
  const fields = prototype.pageOrder.flatMap(pageId => Object.values(prototype.pages[pageId].nodes).filter(node => node.type === "input").map(node => ({node, pageId})));
  let activePageId = options.initialPageId || prototype.experience?.flows?.[0]?.entryPageId || prototype.pageOrder[0];
  let pending = false;
  let failNext = false;
  let fitMode = !options.embedded;
  let submission = 0;
  let timer;
  let feedback = "";
  let feedbackStatus = "normal";
  const entryPageId = activePageId;
  function element(tag, className, text) {
    const item = doc.createElement(tag);
    if (className) item.className = className;
    if (text !== undefined) item.textContent = text;
    return item;
  }
  function button(text, callback) {
    const item = element("button", "", text);
    item.type = "button";
    item.addEventListener("click", callback);
    return item;
  }
  function fieldKey(node) { return node.fieldName || node.id; }
  function fieldValue(node) { return state[fieldKey(node)] ?? ""; }
  function visibleRule(node) {
    const rule = node.visibleWhen;
    if (!rule) return true;
    const value = state[rule.key] ?? "";
    if (rule.operator === "includes") return rule.value.toLocaleLowerCase().includes(value.toLocaleLowerCase());
    return rule.operator === "equals" ? value === rule.value : value !== rule.value;
  }
  function visible(node, page = prototype.pages[activePageId]) {
    if (!node) return false;
    const seen = new Set();
    for (let ancestor = node; ancestor; ancestor = ancestor.parentId && page ? page.nodes[ancestor.parentId] : undefined) {
      if (seen.has(ancestor.id)) return false;
      seen.add(ancestor.id);
      if (!visibleRule(ancestor)) return false;
    }
    return true;
  }
  function visibleInPage(node, page) {
    return visible(node, page);
  }
  function ancestorDepth(node, page) {
    let depth = 0;
    const seen = new Set([node.id]);
    for (let parentId = node.parentId; parentId; parentId = page.nodes[parentId]?.parentId) {
      if (seen.has(parentId)) break;
      seen.add(parentId);
      depth += 1;
    }
    return depth;
  }
  function resolve(value) { return typeof value === "string" && value.startsWith("token:") ? prototype.experience?.tokens[value.slice(6)] : value; }
  function presentation(item, node) {
    const style = node.presentation || {};
    const properties = { background: "background", color: "color", borderColor: "borderColor", radius: "borderRadius", fontSize: "fontSize", fontFamily: "fontFamily", fontWeight: "fontWeight", lineHeight: "lineHeight", align: "textAlign" };
    for (const [name, property] of Object.entries(properties)) {
      const value = resolve(style[name]);
      if (value === undefined) continue;
      item.style[property] = name === "fontSize" ? Number(value) / 16 + "rem" : String(value) + (name === "radius" ? "px" : "");
    }
    if (style.borderColor) { item.style.borderStyle = "solid"; item.style.borderWidth = "1px"; }
  }
  root.replaceChildren();
  root.className = "deliverable-app " + (responsive ? "deliverable-responsive" : "deliverable-fixed") + (options.embedded ? " deliverable-embedded" : "");
  const skip = element("a", "deliverable-skip", "Skip to prototype"); skip.href = "#prototype-page";
  const toolbar = element("header", "deliverable-toolbar");
  const identity = element("div", "deliverable-title");
  identity.append(element("strong", "", prototype.name));
  const subtitle = element("span"); identity.append(subtitle);
  const controls = element("div", "deliverable-review");
  const navigation = element("nav", "deliverable-pages"); navigation.setAttribute("aria-label", "Prototype review controls");
  const back = button("Back", goBack);
  const pageLabel = element("label", "", "Review screen");
  const pageSelect = element("select"); pageSelect.setAttribute("aria-label", "Review screen");
  for (const pageId of prototype.pageOrder) { const option = element("option", "", prototype.pages[pageId].name); option.value = pageId; pageSelect.append(option); }
  pageSelect.addEventListener("change", () => { const reviewing = doc.activeElement === pageSelect; navigate(pageSelect.value); if (reviewing) pageSelect.focus(); }); pageLabel.append(pageSelect);
  navigation.append(back, pageLabel, button("Reset prototype", () => reset()));
  if (!responsive) {
    const fit = button("Actual size", () => { fitMode = !fitMode; fit.textContent = fitMode ? "Actual size" : "Fit artboard"; fit.setAttribute("aria-pressed", String(!fitMode)); fitPage(); });
    fit.setAttribute("aria-pressed", "false"); controls.append(fit);
  }
  if (prototype.pageOrder.some(id => Object.values(prototype.pages[id].nodes).some(node => node.type === "button" && node.action?.type === "submit"))) {
    const failureLabel = element("label", "", "Fail next submission");
    const failure = element("input"); failure.type = "checkbox"; failure.setAttribute("aria-label", "Fail next submission");
    failure.addEventListener("change", () => { failNext = failure.checked; });
    failureLabel.prepend(failure); controls.append(failureLabel);
  }
  controls.append(navigation); toolbar.append(identity, controls);
  const stage = element("div", "deliverable-stage");
  const scaleBox = element("div", "deliverable-scale");
  const pageElement = element("main", "deliverable-page"); pageElement.id = "prototype-page"; pageElement.tabIndex = -1;
  scaleBox.append(pageElement); stage.append(scaleBox); root.append(skip, toolbar, stage);
  function focusPageStart() {
    if (!previewHost || doc.hasFocus()) pageElement.focus({ preventScroll: true });
    stage.scrollTo(0, 0);
    win.scrollTo(0, win.scrollY + pageElement.getBoundingClientRect().top);
  }
  function focusNode(id) {
    const node = Array.from(pageElement.querySelectorAll("[data-node-id]")).find(item => item.dataset.nodeId === id);
    if (!node || node.closest("[hidden]")) return focusPageStart();
    (node.querySelector("input,select,button") || node).focus();
  }
  function rememberPage() {
    history.push({ pageId: activePageId, nodeId: doc.activeElement?.closest("[data-node-id]")?.dataset.nodeId });
  }
  function goBack() {
    const previous = history.pop();
    navigate(previous?.pageId || entryPageId, false, previous?.nodeId);
  }
  function clearSubmission() {
    submission++; win.clearTimeout(timer); timer = undefined;
    pending = false; feedback = ""; feedbackStatus = "normal";
  }
  function navigate(pageId, addHistory = true, returnFocusId) {
    if (!prototype.pages[pageId]) return;
    if (addHistory && pageId !== activePageId) rememberPage();
    clearSubmission(); activePageId = pageId; render();
    if (returnFocusId) focusNode(returnFocusId); else focusPageStart();
  }
  function refreshVisibility() {
    const page = prototype.pages[activePageId];
    for (const item of pageElement.querySelectorAll("[data-node-id]")) item.hidden = !visible(page.nodes[item.dataset.nodeId], page);
  }
  function reset(formId) {
    clearSubmission();
    if (formId) {
      for (const {node} of fields.filter(field => field.node.formId === formId)) { errors.delete(node); state[fieldKey(node)] = initialState[fieldKey(node)] || ""; }
    } else {
      errors.clear();
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, initialState); history.length = 0; activePageId = entryPageId;
      failNext = false; const failure = toolbar.querySelector("input[type=checkbox]"); if (failure) failure.checked = false;
    }
    render();
    if (formId) pageElement.focus(); else focusPageStart();
  }
  function invalidReason(node) {
    const value = fieldValue(node).trim();
    const label = node.label || node.placeholder || "This field";
    if (node.required && !value) return label + " is required.";
    if (value && node.inputType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "Enter a valid email address.";
    if (value && node.inputType === "number" && !Number.isFinite(Number(value))) return "Enter a number.";
    if (value && node.inputType === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value)) return "Choose a valid date.";
    if (value && node.inputType === "select" && !node.options?.some(option => option.value === value)) return "Choose an available option.";
    return "";
  }
  function submit(action) {
    if (pending) return;
    const formFields = fields.filter(field => field.node.formId === action.formId);
    let firstInvalid;
    for (const field of formFields) {
      if (!visibleInPage(field.node, prototype.pages[field.pageId])) { errors.delete(field.node); continue; }
      const error = invalidReason(field.node);
      if (error) { errors.set(field.node, error); firstInvalid ||= field; } else errors.delete(field.node);
    }
    if (firstInvalid) {
      if (activePageId !== firstInvalid.pageId) { rememberPage(); activePageId = firstInvalid.pageId; }
      feedback = "Please correct the highlighted fields. Your entries have been kept."; feedbackStatus = "error";
      render(); focusNode(firstInvalid.node.id); return;
    }
    pending = true; feedback = "Submitting in this browser simulation…"; feedbackStatus = "pending";
    const shouldFail = failNext; failNext = false;
    const failure = toolbar.querySelector("input[type=checkbox]"); if (failure) failure.checked = false;
    const ticket = ++submission; render(); pageElement.querySelector(".deliverable-feedback")?.focus();
    timer = win.setTimeout(() => {
      if (ticket !== submission) return;
      pending = false;
      if (shouldFail) {
        feedback = "Simulated submission failed. Your entries are saved. Select the submit button to retry."; feedbackStatus = "error";
        render(); pageElement.querySelector(".deliverable-feedback")?.focus();
      } else {
        state[action.formId + ".status"] = "success";
        navigate(action.successPageId);
        feedback = "Simulation complete. No data was sent and no real booking or update was made."; feedbackStatus = "success"; render(); pageElement.focus();
      }
    }, 450);
  }
  function perform(node) {
    if (node.navigateToPageId) return navigate(node.navigateToPageId);
    const action = node.action;
    if (!action) return;
    if (action.type === "back") return goBack();
    if (action.type === "reset") return reset(action.formId);
    if (action.type === "submit") return submit(action);
    if (action.type === "set-state") { state[action.key] = action.value; render(); focusNode(node.id); }
  }
  function nodeElement(node, page, heading) {
    let item;
    if (node.type === "button") {
      item = node.action?.type === "submit" ? element("button", "", node.label) : button(node.label, () => perform(node));
      item.disabled = pending && (node.action?.type === "submit" || node.action?.type === "set-state");
      if (node.action?.type === "submit") {
        item.type = "submit"; item.setAttribute("form", "form-" + node.action.formId); item.dataset.formId = node.action.formId; item.setAttribute("aria-busy", String(pending));
        // Preview intentionally omits sandbox allow-forms. Intercept activation before native submission.
        item.addEventListener("click", event => { event.preventDefault(); perform(node); });
      }
      if (!node.action && !node.navigateToPageId) { item.disabled = true; item.title = "No action is defined for this prototype control"; }
    } else if (node.type === "input") {
      item = element("div");
      const id = "field-" + node.id;
      const label = element("label", "", (node.label || node.placeholder || "Field") + (node.required ? " (required)" : "")); label.htmlFor = id;
      const input = element(node.inputType === "select" ? "select" : "input", "deliverable-control");
      input.id = id; input.name = node.fieldName || node.id;
      if (node.formId) input.setAttribute("form", "form-" + node.formId);
      if (node.inputType === "select") {
        if (!node.options?.some(option => option.value === "")) { const blank = element("option", "", node.placeholder || "Choose an option"); blank.value = ""; input.append(blank); }
        for (const option of node.options || []) { const choice = element("option", "", option.label); choice.value = option.value; input.append(choice); }
      } else { input.type = node.inputType || "text"; input.placeholder = node.placeholder; }
      input.required = node.required === true;
      input.disabled = pending;
      if (node.inputType === "email") input.autocomplete = "email";
      if (node.inputType === "tel") input.autocomplete = "tel";
      input.value = fieldValue(node);
      const describedBy = [];
      item.append(label, input);
      if (node.helpText) { const help = element("span", "deliverable-help", node.helpText); help.id = id + "-help"; describedBy.push(help.id); item.append(help); }
      const message = errors.get(node);
      const error = element("span", "deliverable-error", message || ""); error.id = id + "-error"; error.hidden = !message; item.append(error); describedBy.push(error.id);
      input.setAttribute("aria-describedby", describedBy.join(" ")); input.setAttribute("aria-invalid", String(Boolean(message)));
      function updateField() {
        state[fieldKey(node)] = input.value;
        if (errors.delete(node)) {
          input.setAttribute("aria-invalid", "false");
          error.hidden = true; error.textContent = "";
        }
        refreshVisibility();
      }
      input.addEventListener("input", updateField);
      input.addEventListener("change", updateField);
      input.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing || node.inputType === "select" || !node.formId) return;
        event.preventDefault();
        const submitter = Object.values(page.nodes).find(candidate => candidate.type === "button" && candidate.action?.type === "submit" && candidate.action.formId === node.formId && visibleInPage(candidate, page));
        if (submitter) perform(submitter);
      });
      presentation(input, node);
    } else if (node.type === "image") {
      item = element("div"); item.setAttribute("role", "img"); item.setAttribute("aria-label", "Image placeholder: " + node.alt);
      item.append(element("strong", "", "Image placeholder"), element("span", "", node.alt));
    } else if (node.type === "text") {
      const isHeading = node.fontSize >= 24;
      item = element(isHeading ? (heading.used ? "h2" : "h1") : "p", "", node.text);
      if (isHeading) heading.used = true;
      item.style.fontSize = node.fontSize / 16 + "rem";
      if (node.color) item.style.color = resolve(node.color);
    } else {
      item = element("div");
      if (node.fill) item.style.background = resolve(node.fill);
      item.style.setProperty("--node-gap", (node.gap ?? 16) + "px"); item.style.setProperty("--node-padding", (node.padding ?? (node.parentId ? 0 : 24)) + "px");
      if (responsive) for (const childId of node.childIds) item.append(nodeElement(page.nodes[childId], page, heading));
    }
    item.className = "deliverable-node " + node.type + (node.type === "container" ? " " + node.layout + (!node.parentId ? " root" : "") : "");
    item.dataset.nodeId = node.id; item.hidden = !visible(node, page);
    if (responsive) {
      item.style.setProperty("--node-basis", Math.min(node.width, 400) + "px");
      item.style.setProperty("--node-grow", String(node.width));
      if (node.type === "image") item.style.setProperty("--image-height", Math.min(node.height, 360) + "px");
    } else { item.style.left = node.x + "px"; item.style.top = node.y + "px"; item.style.width = node.width + "px"; item.style.height = node.height + "px"; }
    if (node.type !== "input") presentation(item, node);
    return item;
  }
  function fitPage() {
    if (responsive) return;
    const page = prototype.pages[activePageId];
    const scale = fitMode ? Math.min(1, Math.max(80, stage.clientWidth - (win.innerWidth <= 680 ? 16 : 48)) / page.width, Math.max(80, win.innerHeight - toolbar.clientHeight - 48) / page.height) : 1;
    scaleBox.style.width = page.width * scale + "px"; scaleBox.style.height = page.height * scale + "px";
    pageElement.style.transform = "scale(" + scale + ")";
  }
  function render() {
    const page = prototype.pages[activePageId];
    const screenChanged = pageElement.dataset.pageId !== page.id;
    pageElement.replaceChildren(); pageElement.dataset.pageId = page.id; pageElement.dataset.pageState = page.state || "normal"; pageElement.setAttribute("aria-label", page.name);
    pageElement.setAttribute("aria-busy", String(pending || page.state === "loading"));
    subtitle.textContent = (prototype.experience?.platform || prototype.preset) + " · Browser simulation · " + (responsive ? "Responsive layout" : "Fixed artboard") + " · " + page.name;
    pageSelect.value = page.id; back.disabled = history.length === 0;
    pageElement.style.width = responsive ? "100%" : page.width + "px";
    pageElement.style.height = responsive ? "auto" : page.height + "px";
    scaleBox.style.maxWidth = responsive ? Math.max(page.width, prototype.preset === "web" ? 960 : 390) + "px" : "none";
    const status = element("div", "deliverable-feedback", feedback); status.dataset.status = feedbackStatus; status.tabIndex = -1; status.setAttribute("role", feedbackStatus === "error" ? "alert" : "status"); status.setAttribute("aria-live", feedbackStatus === "error" ? "assertive" : "polite"); pageElement.append(status);
    const formIds = new Set(Object.values(page.nodes).flatMap(node => node.type === "input" && node.formId ? [node.formId] : node.type === "button" && node.action?.type === "submit" ? [node.action.formId] : []));
    for (const formId of formIds) {
      const form = element("form"); form.id = "form-" + formId; form.noValidate = true; form.hidden = true;
      form.addEventListener("submit", event => {
        event.preventDefault();
        const submitter = page.nodes[event.submitter?.dataset.nodeId] || Object.values(page.nodes).find(node => node.type === "button" && node.action?.type === "submit" && node.action.formId === formId && visibleInPage(node, page));
        if (submitter) perform(submitter);
      });
      pageElement.append(form);
    }
    const heading = { used: false };
    const rank = { container: 0, image: 1, input: 2, text: 3, button: 4 };
    const nodes = responsive ? page.rootNodeIds.map(id => page.nodes[id]) : Object.values(page.nodes).sort((left, right) => rank[left.type] - rank[right.type] || (left.type === "container" && right.type === "container" ? ancestorDepth(left, page) - ancestorDepth(right, page) || right.width * right.height - left.width * left.height || left.id.localeCompare(right.id) : left.id.localeCompare(right.id)));
    for (const node of nodes) pageElement.append(nodeElement(node, page, heading));
    fitPage();
    if (screenChanged) previewHost?.postMessage({ type: "canvas-ui-preview-screen", pageId: page.id }, "*");
  }
  function selectPreviewScreen(event) {
    if (event.source !== previewHost || event.data?.type !== "canvas-ui-preview-select") return;
    const pageId = event.data.pageId;
    if (pageId !== activePageId && prototype.pageOrder.includes(pageId)) navigate(pageId);
  }
  function requestPreviewClose(event) {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || win.parent === win) return;
    // Let an active native search field consume its first Escape to clear the query.
    if (event.target?.tagName === "INPUT" && event.target.type === "search" && event.target.value !== "") return;
    win.parent.postMessage({ type: "canvas-ui-preview-close" }, "*");
  }
  if (previewHost) win.addEventListener("message", selectPreviewScreen);
  win.addEventListener("resize", fitPage); doc.addEventListener("keydown", requestPreviewClose); render();
  return () => {
    clearSubmission(); win.removeEventListener("resize", fitPage); doc.removeEventListener("keydown", requestPreviewClose);
    win.removeEventListener("message", selectPreviewScreen); root.replaceChildren();
  };
}
`;

export const UI_PROTOTYPE_SCRIPT = UI_PROTOTYPE_RUNTIME_SOURCE.replace("export function mountUiPrototype", "function mountUiPrototype");
