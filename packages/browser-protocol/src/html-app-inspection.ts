import { createHash } from "node:crypto";

import { parseHtmlAppInspectionRequest, type HtmlAppInspection, type HtmlAppInspectionExpectation, type HtmlAppInspectionFinding, type HtmlAppInspectionProbe, type HtmlAppInspectionRequest } from "./index.js";

export function inspectionSource(raw: HtmlAppInspectionRequest): { input: HtmlAppInspectionRequest; html: string } {
  const input = parseHtmlAppInspectionRequest(raw), bytes = Buffer.from(input.htmlBase64, "base64");
  if (bytes.length !== input.htmlBytes || bytes.toString("base64") !== input.htmlBase64 || hash(bytes) !== input.htmlContentHash) throw new Error("HTML inspection source bytes or digest were invalid.");
  const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!html.startsWith("<!doctype html>")) throw new Error("HTML inspection requires a complete canonical document.");
  return { input, html };
}

function hash(bytes: Buffer): string { return `sha256:${createHash("sha256").update(bytes).digest("hex")}`; }

// These expressions run inside the actual opaque App frame in both browser engines.
export const INSPECTION_FRAME_READY_SCRIPT = `(async () => {
  for (let attempt = 0; attempt < 280; attempt++) {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const app = document.getElementById('canvas-html-app');
    if (!app || [...app.sandbox].sort().join(' ') !== 'allow-forms allow-scripts') throw new Error('HTML App inspection sandbox changed.');
    if (app.dataset.canvasHtmlReady === 'true') return true;
    await new Promise(resolve => setTimeout(resolve,100));
  }
  throw new Error('HTML App did not finish rendering its current page.');
})()`;

export const INSPECTION_READY_SCRIPT = `(async () => {
  if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, {once:true}));
  await document.fonts.ready;
  await Promise.allSettled([...document.images].map(image => image.decode()));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return true;
})()`;

export const INSPECTION_DOM_SCRIPT = `(() => {
  const findings = [];
  const add = (severity, code, message, element) => {
    if (findings.length >= 70) return;
    const selector = element ? (element.id ? '#' + CSS.escape(element.id) : element.tagName.toLowerCase() + (element.getAttribute('name') ? '[name=' + JSON.stringify(element.getAttribute('name')) + ']' : '')) : undefined;
    findings.push({severity, code, message: message.slice(0, 900), ...(selector ? {selector:selector.slice(0,300)} : {})});
  };
  const visible = element => { const r = element.getBoundingClientRect(), s = getComputedStyle(element); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0' && !element.closest('[hidden],[inert],[aria-hidden="true"]') && (!element.checkVisibility || element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})); };
  const name = element => {
    const labelled = (element.getAttribute('aria-labelledby') || '').split(/\\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim();
    return labelled || element.getAttribute('aria-label')?.trim() || [...(element.labels || [])].map(label => label.textContent).join(' ').trim()
      || element.getAttribute('title')?.trim() || (element.tagName === 'INPUT' && ['submit','button','reset'].includes(element.type) ? element.value : '')
      || (element.matches('button,a,[role="button"]') ? (element.textContent?.trim() || element.querySelector('img[alt]')?.getAttribute('alt') || element.querySelector('svg title')?.textContent) : '');
  };
  let hasBottomDockCache;
  const hasBottomDock = () => {
    if (hasBottomDockCache !== undefined) return hasBottomDockCache;
    const minTop = innerHeight * .55;
    for (const candidate of document.body ? document.body.querySelectorAll(':not(option):not(optgroup)') : []) {
      const pos = getComputedStyle(candidate).position;
      if ((pos === 'fixed' || pos === 'sticky') && candidate.getBoundingClientRect().top > minTop) {
        hasBottomDockCache = true;
        return true;
      }
    }
    hasBottomDockCache = false;
    return false;
  };
  const coveredByBottomDock = element => {
    if (!hasBottomDock()) return false;
    const r = element.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (r.top < 0 || r.bottom > innerHeight || x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return false;
    const hit = document.elementFromPoint(x,y);
    if (!hit || hit === element || element.contains(hit) || hit.contains(element) || hit.closest('[role="status"],[role="alert"],[role="dialog"]')) return false;
    if ([...(element.labels || [])].some(label => label.contains(hit))) return false;
    for (let parent = hit; parent && parent !== document.body; parent = parent.parentElement) {
      if (['fixed','sticky'].includes(getComputedStyle(parent).position) && parent.getBoundingClientRect().top > innerHeight * .55) return true;
    }
    return false;
  };
  if (!document.documentElement.lang.trim()) add('warning','missing_language','Set the HTML language for screen readers.');
  if (!document.title.trim()) add('warning','missing_title','Give this screen a meaningful document title.');
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 2) {
    add('error','horizontal_overflow','Content exceeds the viewport by ' + Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth) + 'px.');
    [...document.body.querySelectorAll('*')].filter(visible).filter(element => element.getBoundingClientRect().right > innerWidth + 2).slice(0,5).forEach(element => add('warning','overflow_element','This visible element extends beyond the viewport.',element));
  }
  for (const image of document.images) {
    if (!visible(image)) continue;
    if (!image.complete || image.naturalWidth === 0) add('error','missing_image','A visible image did not load.',image);
    if (!image.hasAttribute('alt') && image.getAttribute('role') !== 'presentation') add('error','missing_image_alt','A visible image needs alternative text, or empty alt for decoration.',image);
  }
  const controls = [...document.querySelectorAll('button,a[href],input:not([type="hidden"]),select,textarea,[role="button"]')];
  const interactiveControls = controls.filter(element => visible(element) && !element.matches(':disabled') && !element.closest('[aria-disabled="true"]')).length;
  for (const element of controls) {
    if (!visible(element)) continue;
    if (!name(element)) add('error','missing_accessible_name','This visible control has no accessible name or associated label.',element);
    const r = element.getBoundingClientRect();
    if (coveredByBottomDock(element)) add('warning','obscured_control','A fixed bottom control or navigation bar covers this control. Review spacing and initial visibility.',element);
    if (element.matches('button,[role="button"],input[type="checkbox"],input[type="radio"]') && !element.labels?.length && (r.width < 24 || r.height < 24)) add('warning','small_target','The control target is smaller than 24 CSS pixels.',element);
  }
  const parseColor = value => { const match = /^rgba?\\(([^)]+)\\)$/.exec(value); if (!match) return undefined; const values = match[1].split(/[,\\s/]+/).filter(Boolean).map(Number); return values.length >= 3 && (values.length < 4 || values[3] >= .99) ? values.slice(0,3) : undefined; };
  const luminance = color => color.map(value => value/255).map(value => value <= .04045 ? value/12.92 : Math.pow((value+.055)/1.055,2.4)).reduce((sum,value,index) => sum+value*[.2126,.7152,.0722][index],0);
  let textCount = 0;
  for (const element of document.querySelectorAll('h1,h2,h3,h4,p,span,label,button,a,li,td,th,small')) {
    if (++textCount > 1500) break;
    if (!visible(element) || ![...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim())) continue;
    const style = getComputedStyle(element), size = parseFloat(style.fontSize);
    if (coveredByBottomDock(element)) add('warning','obscured_text','A fixed bottom control or navigation bar covers this text. Reserve content space for persistent controls.',element);
    if (size < 12) add('warning','small_text','Text is smaller than 12 CSS pixels.',element);
    if (['hidden','clip'].includes(style.overflowX) && style.textOverflow !== 'ellipsis' && element.scrollWidth > element.clientWidth + 2) add('warning','clipped_text','Text is clipped without an ellipsis.',element);
    let background, ancestor = element, uncertain = false;
    while (ancestor) { const s = getComputedStyle(ancestor); if (s.backgroundImage !== 'none' || s.opacity !== '1') { uncertain = true; break; } background = parseColor(s.backgroundColor); if (background) break; ancestor = ancestor.parentElement; }
    const foreground = parseColor(style.color);
    if (!foreground || uncertain) continue;
    background ||= [255,255,255];
    const a = luminance(foreground), b = luminance(background), ratio = (Math.max(a,b)+.05)/(Math.min(a,b)+.05), minimum = size >= 24 || (size >= 18.66 && parseInt(style.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio + .05 < minimum) add('warning','low_text_contrast','Text contrast is approximately ' + ratio.toFixed(2) + ':1; review against ' + minimum + ':1.',element);
  }
  // Form values and placeholders are painted by the control, not DOM text nodes.
  // Only block on simple opaque colors; compositing still needs visual review.
  for (const element of controls.slice(0,1500)) {
    if (!element.matches('textarea,input') || (element.tagName === 'INPUT' && !['text','search','tel','url','email','password','number'].includes(element.type))) continue;
    if (!visible(element) || element.matches(':disabled') || element.closest('[aria-disabled="true"]')) continue;
    const placeholder = element.matches(':placeholder-shown') && !!element.getAttribute('placeholder')?.trim();
    if (!placeholder && !element.value.trim()) continue;
    const style = getComputedStyle(element,placeholder ? '::placeholder' : null);
    if (style.opacity !== '1' || style.visibility !== 'visible' || style.textShadow !== 'none' || parseFloat(style.webkitTextStrokeWidth || '0') > 0) continue;
    const foreground = parseColor(style.webkitTextFillColor || style.color);
    if (!foreground) continue;
    let background, uncertain = false;
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      const s = getComputedStyle(ancestor);
      if (s.opacity !== '1' || s.filter !== 'none' || s.mixBlendMode !== 'normal' || (s.backdropFilter && s.backdropFilter !== 'none')) { uncertain = true; break; }
      if (background) continue;
      if (s.backgroundImage !== 'none') { uncertain = true; break; }
      background = parseColor(s.backgroundColor);
      if (!background && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent') { uncertain = true; break; }
    }
    if (uncertain) continue;
    background ||= [255,255,255];
    const size = parseFloat(style.fontSize), minimum = size >= 24 || (size >= 18.66 && parseInt(style.fontWeight) >= 700) ? 3 : 4.5;
    const a = luminance(foreground), b = luminance(background), ratio = (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    if (ratio + .05 < minimum) add('error','low_input_contrast',(placeholder ? 'Input placeholder' : 'Input text') + ' contrast is approximately ' + ratio.toFixed(2) + ':1; use at least ' + minimum + ':1.',element);
  }
  return {findings,interactiveControls};
})()`;

export function inspectionProbePreparation(probe: HtmlAppInspectionProbe): string {
  // Native pointerdown must trigger focus/blur in its normal order. Focusing
  // here can move a submit button before the click and conceal a lost click.
  return `(() => { const elements = document.querySelectorAll(${JSON.stringify(probe.selector)}); if (elements.length !== 1) throw new Error('Probe selector must match exactly one element.'); const element = elements[0]; const style = getComputedStyle(element); if (element.disabled || element.closest('[hidden],[inert]') || style.display === 'none' || style.visibility === 'hidden') throw new Error('Probe target is not available.'); element.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}); ${probe.type === "click" ? "" : "element.focus();"} const r = element.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) throw new Error('Probe target is not visible.'); const point={x:r.x+r.width/2,y:r.y+r.height/2}; const hit=document.elementFromPoint(point.x,point.y); if (!hit || (hit!==element && !element.contains(hit))) throw new Error('Probe target is obscured.'); return point; })()`;
}

export function inspectionFillScript(probe: Extract<HtmlAppInspectionProbe, { type: "fill" }>): string {
  return `(() => { const element = document.querySelector(${JSON.stringify(probe.selector)}); if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) || element.readOnly || element.disabled || (element instanceof HTMLInputElement && ['file','hidden','checkbox','radio','submit','button','reset'].includes(element.type))) throw new Error('Fill requires an editable text input or textarea.'); const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype,'value').set.call(element,${JSON.stringify(probe.value)}); element.dispatchEvent(new Event('input',{bubbles:true})); element.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`;
}

/** Match an enabled native option by value, preserving normal input/change listeners. */
export function inspectionSelectScript(probe: Extract<HtmlAppInspectionProbe, { type: "select" }>): string {
  return `(() => {
    const element = document.querySelector(${JSON.stringify(probe.selector)});
    if (!(element instanceof HTMLSelectElement) || element.multiple || element.matches(':disabled')) throw new Error('Select requires an enabled native single-select.');
    const options = [...element.options].filter(option => option.value === ${JSON.stringify(probe.value)});
    if (options.length !== 1 || options[0].matches(':disabled') || options[0].closest('[hidden]')) throw new Error('Select requires exactly one available option with this value.');
    // Native options have no useful layout boxes while collapsed. A hidden
    // option group still removes its choices from the user's keyboard path.
    for (let ancestor = options[0]; ancestor !== element; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).display === 'none') throw new Error('Select cannot choose a hidden option.');
    }
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(element,${JSON.stringify(probe.value)});
    element.dispatchEvent(new Event('input',{bubbles:true}));
    element.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  })()`;
}

function inspectionExpectationScript(expectation: HtmlAppInspectionExpectation, waitForMatch = false): string {
  return `(async () => {
    const matches=() => {
    const expected=${JSON.stringify(expectation)}, elements=document.querySelectorAll(expected.selector);
    if(elements.length>1)throw new Error('Expected outcome selector must match at most one element.');
    const element=elements[0];
    const visible=!!element && element.checkVisibility({opacityProperty:true,visibilityProperty:true}) && element.getClientRects().length>0;
    if(expected.state==='hidden')return !visible;
    if(!visible)return false;
    if(expected.state==='visible')return true;
    if(expected.state==='text')return (element.innerText ?? element.textContent ?? '').replace(/\\s+/gu,' ').trim()===expected.value.replace(/\\s+/gu,' ').trim();
    return (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) && element.value===expected.value;
    };
    for(let attempt=0;${waitForMatch} && attempt<40;attempt++) {
      if(matches())return true;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    return matches();
  })()`;
}

interface InspectionBrowser {
  evaluate<T>(expression: string): Promise<T>;
  probe(probe: HtmlAppInspectionProbe): Promise<void>;
  screenshot(): Promise<Buffer>;
  runtimeErrors(): readonly string[];
}

/** Resize captured pixels without replacing or altering the inspected App's DOM. */
async function fitInspectionScreenshot(browser: InspectionBrowser, original: Buffer, viewport: { width: number; height: number }, maximumBytes: number): Promise<{ bytes: Buffer; width: number; height: number }> {
  if (original.length <= maximumBytes) return { bytes: original, ...viewport };
  const sizes: HtmlAppInspectionRequest["viewport"][] = [];
  const shortSide = Math.min(viewport.width, viewport.height);
  let scale = 1;
  while (Math.round(shortSide * scale) > 240) {
    scale = Math.max(240 / shortSide, scale * .75);
    sizes.push({ width: Math.round(viewport.width * scale), height: Math.round(viewport.height * scale) });
  }
  const encoded = sizes.length === 0 ? null : await browser.evaluate<string | null>(`(async () => {
    const base64 = ${JSON.stringify(original.toString("base64"))};
    let source;
    if (typeof Uint8Array.fromBase64 === 'function') source = Uint8Array.fromBase64(base64);
    else {
      const binary = atob(base64);
      source = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) source[index] = binary.charCodeAt(index);
    }
    const image = await createImageBitmap(new Blob([source], { type: 'image/png' }));
    try {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Screenshot resize is unavailable.');
      for (const size of ${JSON.stringify(sizes)}) {
        canvas.width = size.width; canvas.height = size.height;
        context.drawImage(image, 0, 0, size.width, size.height);
        const png = canvas.toDataURL('image/png').split(',')[1];
        if (!png) throw new Error('HTML inspection returned an invalid resized screenshot.');
        const padding = png.endsWith('==') ? 2 : png.endsWith('=') ? 1 : 0;
        if (png.length / 4 * 3 - padding <= ${maximumBytes}) return png;
      }
      return null;
    } finally { image.close(); }
  })()`);
  if (encoded === null) throw new Error("HTML inspection cannot fit every interaction screenshot within maxOutputBytes. Inspect a shorter interaction sequence.");
  const invalid = "HTML inspection returned an invalid resized screenshot.";
  if (typeof encoded !== "string" || encoded.length > Math.ceil(maximumBytes / 3) * 4) throw new Error(invalid);
  const bytes = Buffer.from(encoded, "base64");
  const size = bytes.length >= 24 && sizes.find(({ width, height }) => bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height);
  if (!size || bytes.length > maximumBytes || !bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error(invalid);
  return { bytes, ...size };
}

export async function inspectHtmlApp(input: HtmlAppInspectionRequest, rendererVersion: string, browser: InspectionBrowser): Promise<HtmlAppInspection> {
  const findings: HtmlAppInspectionFinding[] = [], screenshots: HtmlAppInspection["screenshots"] = [], probes: HtmlAppInspection["probes"] = [];
  let interactiveControls = 0;
  const capture = async (label: HtmlAppInspection["screenshots"][number]["label"]) => {
    await browser.evaluate(INSPECTION_READY_SCRIPT);
    const dom = await browser.evaluate<{ findings: HtmlAppInspectionFinding[]; interactiveControls: number }>(INSPECTION_DOM_SCRIPT);
    findings.push(...dom.findings.map(finding => ({ ...finding, message: `[${label}] ${finding.message}` })));
    interactiveControls = Math.max(interactiveControls, dom.interactiveControls);
    const original = await browser.screenshot();
    if (original.length < 24 || !original.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || original.readUInt32BE(16) !== input.viewport.width || original.readUInt32BE(20) !== input.viewport.height) throw new Error("HTML inspection returned an invalid viewport screenshot.");
    const { bytes, width, height } = await fitInspectionScreenshot(browser, original, input.viewport, Math.floor(input.maxOutputBytes / (input.probes.length + 1)));
    screenshots.push({ label, mediaType: "image/png", base64: bytes.toString("base64"), bytes: bytes.length, sha256: hash(bytes), width, height });
  };
  await capture("initial");
  for (const [index, probe] of input.probes.entries()) {
    const expectation = probe.expect === undefined ? {} : { expect: probe.expect };
    let failureCode: "invalid_expectation" | undefined = probe.expect === undefined ? undefined : "invalid_expectation";
    let failureMessage = probe.expect === undefined ? "The target was unavailable, ambiguous, or could not perform this action." : "The expected outcome selector is invalid or ambiguous; correct the test before evaluating the App.";
    try {
      if (probe.expect !== undefined && await browser.evaluate<boolean>(inspectionExpectationScript(probe.expect))) {
        failureMessage = "The expected outcome was already satisfied before the action; assert a state transition caused by this action.";
        throw new Error(failureMessage);
      }
      failureCode = undefined;
      failureMessage = "The target was unavailable, ambiguous, or could not perform this action.";
      await browser.probe(probe);
      await browser.evaluate(INSPECTION_READY_SCRIPT);
      if (probe.expect !== undefined) {
        failureMessage = "The action did not produce the expected visible, hidden, text or value state.";
        try {
          if (!await browser.evaluate<boolean>(inspectionExpectationScript(probe.expect, true))) throw new Error(failureMessage);
        } catch (error) {
          if (error instanceof Error && error.message.includes("Expected outcome selector must match at most one element")) {
            failureCode = "invalid_expectation";
            failureMessage = "The expected outcome selector is invalid or ambiguous; correct the test before evaluating the App.";
          }
          throw error;
        }
      }
      probes.push({ type: probe.type, selector: probe.selector, ...expectation, status: "passed", message: probe.expect === undefined
        ? "The browser executed this action without an outcome assertion; this alone does not verify an interaction."
        : "The expected outcome changed from unsatisfied to satisfied after this action. Review the screenshots against the primary task." });
    } catch {
      probes.push({ type: probe.type, selector: probe.selector, ...expectation, status: "failed", ...(failureCode === undefined ? {} : { failureCode }), message: failureMessage });
      findings.push({ severity: failureCode === undefined ? "error" : "warning", code: failureCode === undefined ? "interaction_failed" : "interaction_expectation_invalid", message: failureMessage, selector: probe.selector });
    }
    await capture(index === input.probes.length - 1 ? "after-probes" : `after-probe-${index + 1}` as HtmlAppInspection["screenshots"][number]["label"]);
  }
  for (const message of browser.runtimeErrors().slice(0,20)) findings.push({ severity: "error", code: "runtime_error", message: message.slice(0,900) || "An App script failed." });
  const uniqueFindings = [...new Map(findings.map(finding => [JSON.stringify({ ...finding, message: finding.message.replace(/^\[(?:initial|after-probes|after-probe-[1-7])\] /u, "") }), finding])).values()];
  uniqueFindings.sort((left, right) => Number(right.severity === "error") - Number(left.severity === "error"));
  const boundedFindings = uniqueFindings.length <= 100 ? uniqueFindings : [...uniqueFindings.slice(0,99), { severity: "warning" as const, code: "inspection_findings_truncated", message: "More findings exist than this inspection can return. Fix these findings and inspect shorter interaction sequences before approval." }];
  return { schemaVersion: 1, inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport, screenshots, interactiveControls,
    findings: boundedFindings, probes, rendererVersion };
}
