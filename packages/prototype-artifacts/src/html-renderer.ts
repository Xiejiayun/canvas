import type { HtmlPrototypeDocument } from "./contracts.js";
import { prepareHtmlSources, prependHtmlHead } from "./html-sources.js";
import { validatePrototypeArtifactDocument } from "./validation.js";
import { HTML_RUNTIME_ASSETS } from "./html-runtime-assets.js";
import { instrumentHtmlLiveContent } from "./html-content-edit.js";
import { HTML_LIVE_CONTENT_BRIDGE, HTML_LIVE_CONTENT_HOST_BRIDGE } from "./html-live-content-bridge.js";
export type { HtmlLiveComputedStyle, HtmlLiveContentState, HtmlLiveEditableElement } from "./html-live-content-bridge.js";

const LIVE_INSTRUMENTED_CACHE = new WeakMap<HtmlPrototypeDocument, { signature: string; document: HtmlPrototypeDocument }>();
function liveSignature(files: readonly { path: string; content: string }[]): string {
  return files.map(file => `${file.path.length}:${file.path}=${file.content.length}:${file.content}`).join("\0");
}

/** Hosts must also use sandbox="allow-scripts allow-forms"; form-action forbids network submission. */
export const HTML_APP_CSP = "default-src 'none'; script-src 'unsafe-inline' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'";

function escapeHtml(value: string): string { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
function scriptJson(value: unknown): string { return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029"); }

const APP_BRIDGE = String.raw`
(() => {
  const sourceBase = new URL(pagePath, "https://canvas-app.invalid/");
  const send = (type, detail) => parent.postMessage({type, channel:pageChannel, ...detail}, "*");
  ${HTML_RUNTIME_ASSETS}
  // Wait until page handlers can consume Escape before asking its opt-in host.
  if (forwardEscape) window.addEventListener("keydown", event => {
    if (event.key === "Escape" && event.isTrusted && !event.isComposing) setTimeout(() => {
      if (!event.defaultPrevented) send("canvas-html-escape", {});
    }, 0);
  });
  function dataContentType(metadata) {
    if (!metadata) return "text/plain;charset=US-ASCII";
    const split = metadata.indexOf(";");
    const media = split < 0 ? metadata : metadata.slice(0, split).trim();
    const parameters = split < 0 ? "" : metadata.slice(split).replace(/^; *charset=/i, ";charset=");
    if (!media) return "text/plain" + parameters;
    if (!/^[\w!#$%&'*+.^\x60|~-]+\/[\w!#$%&'*+.^\x60|~-]+$/.test(media)) return "text/plain;charset=US-ASCII";
    return media.toLowerCase() + parameters;
  }
  function hexDigit(code) {
    if (code >= 48 && code <= 57) return code - 48; // 0-9
    if (code >= 65 && code <= 70) return code - 55; // A-F
    if (code >= 97 && code <= 102) return code - 87; // a-f
    return -1;
  }
  function dataBytes(payload, base64, head) {
    if (head && !base64) return null;
    if (base64) {
      try {
        // Base64 is ASCII, so a malformed escape cannot produce valid input.
        if (payload.includes("%")) payload = decodeURIComponent(payload);
        if (!head && typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(payload);
        payload = atob(payload);
      } catch (cause) { throw new TypeError("Invalid embedded Base64 data.", {cause}); }
      // HEAD still rejects invalid Base64 but needs no response buffer.
      if (head) return null;
    }
    // Serialized URLs are ASCII. Decode valid escapes as bytes and keep literal percent signs.
    const bytes = new Uint8Array(payload.length);
    let size = 0;
    for (let i = 0; i < payload.length; i++) {
      if (!base64 && payload[i] === "%") {
        const high = hexDigit(payload.charCodeAt(i + 1)), low = hexDigit(payload.charCodeAt(i + 2));
        if (high >= 0 && low >= 0) {
          bytes[size++] = high * 16 + low;
          i += 2;
          continue;
        }
      }
      bytes[size++] = payload.charCodeAt(i);
    }
    return bytes.subarray(0, size);
  }
  window.fetch = async (input, options) => {
    const reference = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    const method = (options?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET" && method !== "HEAD") throw new TypeError("This offline App supports local GET/HEAD fetch only.");
    if (options?.signal?.aborted) throw options.signal.reason;
    const url = new URL(reference, sourceBase);
    if (url.protocol === "data:") {
      const href = url.href.split("#", 1)[0];
      const comma = href.indexOf(",");
      if (comma < 0) throw new TypeError("Invalid embedded data URL.");
      const metadata = href.slice(5, comma).trim();
      const type = metadata.replace(/; *base64$/i, "");
      const body = dataBytes(href.slice(comma + 1), type !== metadata, method === "HEAD");
      const response = new Response(body, {headers:{"Content-Type":dataContentType(type.trim())}});
      Object.defineProperty(response, "url", {value:href});
      return response;
    }
    if (url.origin !== sourceBase.origin) throw new TypeError("Network requests are unavailable in this isolated offline App.");
    let path = decodeURIComponent(url.pathname.slice(1)); if (!path || path.endsWith("/")) path+="index.html";
    const item = Object.hasOwn(resources, path) ? resources[path] : undefined;
    const response = new Response(method === "HEAD" ? null : item?.content ?? "Local file not found", {status:item ? 200 : 404, headers:{"Content-Type":item?.type ?? "text/plain"}});
    Object.defineProperty(response, "url", {value:url.href});
    return response;
  };
  // Local source links are loaded by the trusted wrapper, retaining an opaque origin.
  window.addEventListener("click", event => {
    const link = event.target instanceof Element ? event.target.closest("a,area") : null;
    if (!link || event.defaultPrevented || event.button !== 0) return;
    let target = link.getAttribute("data-canvas-app-target");
    const href=link.getAttribute("href") || "";
    if(href.startsWith("#")) {
      // srcdoc inherits its host baseURI; native anchor resolution would navigate out of the App.
      event.preventDefault(); window.location.hash=href;
      let name=href.slice(1); try{name=decodeURIComponent(name)}catch{}
      const destination=document.getElementById(name) || document.getElementsByName(name)[0];
      if(destination) destination.scrollIntoView(); else if(!name || name.toLowerCase()==="top") window.scrollTo(0,0);
      return;
    }
    if(!target && href && !/^(?:#|data:|javascript:)/i.test(href)) {
      const url=new URL(href,sourceBase), path=decodeURIComponent(url.pathname.slice(1));
      if(url.origin===sourceBase.origin && Object.hasOwn(resources,path) && resources[path].type==="text/html") target=url.href;
      else {event.preventDefault();return;}
    }
    if (target) { event.preventDefault(); send("canvas-html-navigate", {target}); }
    else if (link.hasAttribute("data-canvas-external-link")) event.preventDefault();
  });
  window.addEventListener("submit", event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    const target = form.getAttribute("data-canvas-app-target");
    if (target && form.method.toLowerCase() === "get") {
      event.preventDefault(); const url = new URL(target, "https://canvas-app.invalid/");
      for (const [key, value] of new FormData(form)) if (typeof value === "string") url.searchParams.append(key,value);
      send("canvas-html-navigate", {target:url.href});
    }
  });
  const location = new URL(pagePath, "https://canvas-app.invalid/");
  Object.defineProperty(window, "canvasAppLocation", {value:Object.freeze({href:location.href,pathname:location.pathname,search:location.search,hash:location.hash}), configurable:false});
  window.addEventListener("error", event => {
    const message=event instanceof ErrorEvent ? event.message || "An App script failed." : "An App " + (event.target?.localName || "source") + " resource could not load. Check its source file.";
    send("canvas-html-runtime-error", {message:String(message).slice(0,1000)});
  }, true);
  window.addEventListener("unhandledrejection", event => send("canvas-html-runtime-error", {message:String(event.reason).slice(0,1000)}));
  window.addEventListener("securitypolicyviolation", event => send("canvas-html-runtime-error", {message:"An App resource was blocked by its offline policy (" + event.violatedDirective + ")."}));
  window.addEventListener("load", () => {
    let fragment=location.hash.slice(1); try{fragment=decodeURIComponent(fragment)}catch{}
    if (fragment) document.getElementById(fragment)?.scrollIntoView();
    send("canvas-html-ready", {path:location.pathname});
  });
})();`;

const CONTENT_EDITOR_BRIDGE = String.raw`
(() => {
  const select = event => {
    event.preventDefault(); event.stopImmediatePropagation();
    const target=event.target instanceof Element ? event.target.closest("[data-canvas-content-id]") : null;
    if(!target) return;
    for(const selected of document.querySelectorAll("[data-canvas-content-selected]")) selected.removeAttribute("data-canvas-content-selected");
    target.setAttribute("data-canvas-content-selected", "true");
    parent.postMessage({type:"canvas-html-content-select",channel:contentEditorChannel,id:target.getAttribute("data-canvas-content-id")},"*");
  };
  window.addEventListener("click",select,true);
  window.addEventListener("submit",event=>{event.preventDefault();event.stopImmediatePropagation()},true);
  window.addEventListener("keydown",event=>{if(event.key==="Enter" || event.key===" ") select(event)},true);
  window.addEventListener("DOMContentLoaded",()=>{
    const style=document.createElement("style");
    style.textContent="[data-canvas-content-id]{cursor:text!important}[data-canvas-content-id]:hover{outline:2px dashed #6366f1!important;outline-offset:3px!important}[data-canvas-content-selected]{outline:2px solid #4f46e5!important;outline-offset:3px!important}";
    document.head.append(style);
    for(const target of document.querySelectorAll("[data-canvas-content-id]")) target.setAttribute("tabindex","0");
  });
})();`;

/**
 * Prepare canonical browser source without evaluating authored JavaScript in the host.
 * Original files remain unchanged. The export itself encloses the App in an opaque iframe.
 * Escape forwarding requires an explicit runtime channel; hosts must validate
 * the sending window and current channel before responding to the message.
 */
export function renderHtmlPrototypeHtml(document: HtmlPrototypeDocument, options: { contentEditorChannel?: string; runtimeChannel?: string; liveContentEditor?: boolean; forwardEscape?: boolean } = {}): string {
  validatePrototypeArtifactDocument(document);
  const liveContentEditor = options.liveContentEditor === true;
  if (liveContentEditor && !options.runtimeChannel) throw new Error("Live content editing requires a runtime channel.");
  let sourceDocument = document;
  if (liveContentEditor) {
    const signature = liveSignature(document.files);
    const cached = LIVE_INSTRUMENTED_CACHE.get(document);
    if (cached?.signature === signature) sourceDocument = cached.document;
    else {
      sourceDocument = { ...document, files: document.files.map(file => /\.html?$/iu.test(file.path) ? { ...file, content: instrumentHtmlLiveContent(file.content) } : file) };
      LIVE_INSTRUMENTED_CACHE.set(document, { signature, document: sourceDocument });
    }
  }
  const bundle = prepareHtmlSources(sourceDocument);
  const bootstrap = `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(HTML_APP_CSP)}"><script type="importmap">${scriptJson({imports:bundle.imports})}</script>`;
  const pages = Object.fromEntries(Object.entries(bundle.pages).map(([path, html]) => [path, prependHtmlHead(html, bootstrap)]));
  const editorChannel = options.contentEditorChannel;
  if (editorChannel !== undefined && (!editorChannel || editorChannel.length > 200)) throw new Error("Content editor channel must contain 1–200 characters.");
  const runtimeChannel = options.runtimeChannel;
  if (runtimeChannel !== undefined && (!runtimeChannel || runtimeChannel.length > 200)) throw new Error("Runtime channel must contain 1–200 characters.");
  const editorSetup = editorChannel === undefined ? "" : `const contentEditorChannel=${scriptJson(editorChannel)};`;
  const source = `const pages=${scriptJson(pages)},resources=${scriptJson(bundle.resources)},serializedResources=JSON.stringify(resources).replaceAll("<","\\\\u003c").replaceAll(">","\\\\u003e").replaceAll("&","\\\\u0026").replaceAll("\\u2028","\\\\u2028").replaceAll("\\u2029","\\\\u2029"),hostChannel=${scriptJson(runtimeChannel ?? null)},bridge=${scriptJson(`const forwardEscape=${options.forwardEscape === true && runtimeChannel !== undefined};` + editorSetup + (editorChannel === undefined ? "" : CONTENT_EDITOR_BRIDGE) + (liveContentEditor ? HTML_LIVE_CONTENT_BRIDGE : "") + APP_BRIDGE)};` + String.raw`
const frame=document.getElementById("canvas-html-app");
const channelSeed=Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
let navigation=0,pageChannel,state={status:"loading"};
const notify=()=>{if(hostChannel && parent!==window)parent.postMessage({type:"canvas-html-frame-state",channel:hostChannel,...state},"*");};
function injectHead(html,setup) {
  let done=false;
  const result=html.replace(/<!--[\s\S]*?-->|(<head(?:\s[^>]*)?>)/gi,(match,head)=>{if(head && !done){done=true;return head+setup;}return match;});
  return done?result:"<head>"+setup+"</head>"+html;
}
function show(target) {
  let url,path;
  try {url=new URL(target,"https://canvas-app.invalid/");path=decodeURIComponent(url.pathname.slice(1));} catch {return;}
  if(url.origin!=="https://canvas-app.invalid" || !Object.hasOwn(pages,path)) return;
  frame.dataset.canvasHtmlReady="false"; delete frame.dataset.canvasHtmlError;
  document.documentElement.dataset.canvasHtmlReady="false";
  pageChannel=channelSeed+":"+(++navigation);state={status:"loading"};notify();
  const setup="<script>(()=>{const pagePath="+JSON.stringify(url.href).replaceAll("<","\\u003c")+",pageChannel="+JSON.stringify(pageChannel)+",resources="+serializedResources+";"+bridge+"})();<"+"/script>";
  // Authored source in setup can contain dollar replacement patterns, including currency code.
  frame.srcdoc=injectHead(pages[path],setup);
  frame.dataset.canvasHtmlPath=path;
}
window.addEventListener("message",event=>{
  if(hostChannel && event.source===parent && event.data?.type==="canvas-html-request-state" && event.data.channel===hostChannel){notify();return;}
  if(event.source!==frame.contentWindow || !event.data || typeof event.data!=="object") return;
` + (editorChannel === undefined ? "" : `  if(event.data.type==="canvas-html-content-select" && event.data.channel===${scriptJson(editorChannel)} && typeof event.data.id==="string") parent.postMessage({type:"canvas-html-content-select",channel:${scriptJson(editorChannel)},id:event.data.id},"*");\n`) + String.raw`
  if(event.data.channel!==pageChannel) return;
` + (options.forwardEscape === true && runtimeChannel !== undefined ? `  if(event.data.type==="canvas-html-escape") parent.postMessage({type:"canvas-html-escape",channel:hostChannel},"*");\n` : "") + String.raw`
  if(event.data.type==="canvas-html-navigate" && typeof event.data.target==="string") show(event.data.target);
  if(event.data.type==="canvas-html-ready") { frame.dataset.canvasHtmlReady="true"; document.documentElement.dataset.canvasHtmlReady="true"; if(state.status!=="error"){state={status:"ready"};notify();} }
  if(event.data.type==="canvas-html-runtime-error" && typeof event.data.message==="string") {const message=event.data.message.slice(0,1000);frame.dataset.canvasHtmlError=message;state={status:"error",message};notify();}
});
` + (options.forwardEscape === true && runtimeChannel !== undefined ? `window.addEventListener("keydown",event=>{if(event.key==="Escape" && event.isTrusted && !event.isComposing) setTimeout(()=>{if(!event.defaultPrevented) parent.postMessage({type:"canvas-html-escape",channel:hostChannel},"*");},0);});` : "") + (liveContentEditor ? HTML_LIVE_CONTENT_HOST_BRIDGE : "") + `show(${scriptJson(document.entrypoint.split("/").map(encodeURIComponent).join("/"))});`;
  const output = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(HTML_APP_CSP)}"><title>${escapeHtml(document.name)}</title><style>html,body{margin:0;width:100%;height:100%;background:white}#canvas-html-app{display:block;width:100%;height:100vh;border:0}</style></head><body><iframe id="canvas-html-app" title="${escapeHtml(document.name)}" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"></iframe><script>(()=>{${source}})();</script></body></html>`;
  if (new TextEncoder().encode(output).byteLength > 16 * 1024 * 1024) throw new Error("Prepared HTML App exceeds the 16 MiB rendering budget; reduce repeated embedded assets or source size.");
  return output;
}
