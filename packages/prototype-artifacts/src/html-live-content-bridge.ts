/** Computed style metadata for an editable live content element. */
export interface HtmlLiveComputedStyle {
  fontWeight?: string;
  textAlign?: string;
  color?: string;
  fontSize?: string;
  backgroundColor?: string;
}

/** Editable element metadata reported by the live content runtime bridge. */
export interface HtmlLiveEditableElement {
  id: string;
  tagName?: string;
  text?: string;
  style?: Partial<Record<"color" | "backgroundColor" | "fontSize" | "textAlign" | "fontWeight", string>>;
  computedStyle?: HtmlLiveComputedStyle;
  fontWeight?: string;
  textAlign?: string;
  color?: string;
  fontSize?: string;
}

/** Live content state payload posted from the sandboxed HTML App runtime. */
export interface HtmlLiveContentState {
  pagePath: string;
  ids: string[];
  selectedId?: string;
  selectedElement?: HtmlLiveEditableElement;
  computedStyles?: Record<string, HtmlLiveComputedStyle>;
  elements?: HtmlLiveEditableElement[];
}

/** Runs inside the existing opaque App frame, without replacing its DOM or JavaScript state. */
export const HTML_LIVE_CONTENT_BRIDGE = String.raw`
(() => {
  const path=decodeURIComponent(new URL(pagePath,"https://canvas-app.invalid/").pathname.slice(1));
  const properties={color:"color",backgroundColor:"background-color",fontSize:"font-size",textAlign:"text-align",fontWeight:"font-weight"};
  const targets=new Map();
  const draftOriginals=new Map();
  let originalStyles=new WeakMap();
  let enabled=false,selectedId,lastState,scheduled=false,initialized=false;
  const send=detail=>parent.postMessage({type:"canvas-html-content-state",channel:pageChannel,pagePath:path,...detail},"*");
  function valid(target) {
    if(!target.element.isConnected || target.node.parentNode!==target.element || target.node.data!==target.text) return false;
    let boundary=0;
    for(const child of target.element.childNodes){if(child===target.node)return boundary===target.boundary;if(child.nodeType!==Node.TEXT_NODE)boundary++;}
    return false;
  }
  function visible(target) {
    if(!valid(target) || target.element.closest("[hidden],[inert]")) return false;
    const style=getComputedStyle(target.element);
    if(style.visibility==="hidden" || style.visibility==="collapse") return false;
    for(let element=target.element;element;element=element.parentElement)if(getComputedStyle(element).opacity==="0")return false;
    if(!target.node.data) return target.element.getClientRects().length>0;
    const range=document.createRange();range.selectNodeContents(target.node);
    return Array.from(range.getClientRects()).some(rect=>rect.width>0 && rect.height>0);
  }
  function renderable(target) {
    if(!valid(target) || target.element.closest("[hidden],[inert]")) return false;
    const style=getComputedStyle(target.element);
    if(style.visibility==="hidden" || style.visibility==="collapse") return false;
    for(let element=target.element;element;element=element.parentElement) {
      const current=element===target.element ? style : getComputedStyle(element);
      if(current.display==="none" || current.opacity==="0") return false;
    }
    return true;
  }
  function editable(target, id) {
    if(id && id===selectedId) return renderable(target);
    return Boolean((target.node.data || "").trim()) && visible(target);
  }
  function inlineStylesFor(element) {
    const out={};
    for(const [name,prop] of Object.entries(properties)) {
      const value=element.style.getPropertyValue(prop).trim();
      if(value) out[name]=value;
    }
    return out;
  }
  function computedStylesFor(element) {
    const style=getComputedStyle(element);
    return {fontWeight:style.fontWeight,textAlign:style.textAlign,color:style.color,fontSize:style.fontSize,backgroundColor:style.backgroundColor};
  }
  function describeTarget(id,target,computedStyle) {
    const computed=computedStyle ?? computedStylesFor(target.element);
    return {
      id,
      tagName:target.element.localName,
      text:target.text,
      style:inlineStylesFor(target.element),
      computedStyle:computed,
      fontWeight:computed.fontWeight,
      textAlign:computed.textAlign,
      color:computed.color,
      fontSize:computed.fontSize,
    };
  }
  function notify() {
    scheduled=false;
    if(!initialized)return;
    const active=Array.from(targets).filter(([id,target])=>editable(target,id));
    const ids=active.map(([id])=>id);
    if(selectedId && !ids.includes(selectedId)) selectedId=undefined;
    for(const element of document.querySelectorAll("[data-canvas-live-selected],[data-canvas-selected]")) {
      if(!enabled || targets.get(selectedId)?.element!==element) {
        element.removeAttribute("data-canvas-live-selected");
        element.removeAttribute("data-canvas-selected");
      }
    }
    for(const element of document.querySelectorAll("[data-canvas-live-empty]")) {
      const selectedTarget=selectedId ? targets.get(selectedId) : undefined;
      if(!enabled || !selectedTarget || selectedTarget.element!==element || (selectedTarget.element.textContent || "").trim()) element.removeAttribute("data-canvas-live-empty");
    }
    let selectedElement;
    if(enabled && selectedId) {
      const selectedTarget=targets.get(selectedId);
      const element=selectedTarget?.element;
      if(element) {
        if(element.getAttribute("data-canvas-live-selected")!=="true")element.setAttribute("data-canvas-live-selected","true");
        if(element.getAttribute("data-canvas-selected")!=="true")element.setAttribute("data-canvas-selected","true");
        const isEmpty=!(element.textContent || "").trim();
        if(isEmpty) { if(element.getAttribute("data-canvas-live-empty")!=="true")element.setAttribute("data-canvas-live-empty","true"); }
        else element.removeAttribute("data-canvas-live-empty");
        const computedStyle=computedStylesFor(element);
        selectedElement=describeTarget(selectedId,selectedTarget,computedStyle);
      }
    }
    const computedStyles=Object.fromEntries(active.map(([id,target])=>[id,computedStylesFor(target.element)]));
    const elements=active.map(([id,target])=>describeTarget(id,target,computedStyles[id]));
    const state={ids,...(selectedId?{selectedId}:{}),...(selectedElement?{selectedElement}:{}),computedStyles,elements},serialized=JSON.stringify(state);
    if(serialized!==lastState){lastState=serialized;send(state);}
  }
  const schedule=()=>{if(!scheduled){scheduled=true;requestAnimationFrame(notify);}};
  function select(id) {
    const target=targets.get(id);
    if(!target || !(editable(target,id) || (draftOriginals.has(id) && renderable(target))))return;
    selectedId=id;notify();
  }
  function initialize() {
    const seen=new Set();
    for(const element of document.querySelectorAll("[data-canvas-live-content]")) {
      let slots;try{slots=JSON.parse(element.getAttribute("data-canvas-live-content"))}catch{continue;}
      if(!Array.isArray(slots))continue;
      if(slots[0]?.id && !element.hasAttribute("data-canvas-content-id"))element.setAttribute("data-canvas-content-id",slots[0].id);
      for(const slot of slots) {
        if(typeof slot.id!=="string" || typeof slot.text!=="string" || !Number.isInteger(slot.boundary))continue;
        if(seen.has(slot.id)){targets.delete(slot.id);continue;}seen.add(slot.id);
        let boundary=0;
        for(const node of element.childNodes) {
          if(node.nodeType===Node.TEXT_NODE) {
            if(boundary===slot.boundary && node.data===slot.text) targets.set(slot.id,{element,node,boundary,text:slot.text});
          } else boundary++;
        }
      }
    }
    const style=document.createElement("style");
    style.textContent="html[data-canvas-live-editing] [data-canvas-live-content]:hover{outline:2px dashed #6366f1!important;outline-offset:3px!important}html[data-canvas-live-editing] [data-canvas-live-selected]{outline:2px solid #4f46e5!important;outline-offset:3px!important}[data-canvas-content-id][data-canvas-selected=\"true\"]:empty,[data-canvas-live-content][data-canvas-live-selected=\"true\"]:empty,html[data-canvas-live-editing] [data-canvas-live-selected][data-canvas-live-empty=\"true\"]{display:inline-block!important;min-width:1ch!important;min-height:1em!important}";
    document.head.append(style);
    initialized=true;
    new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true});
    window.addEventListener("resize",schedule);
    window.addEventListener("scroll",schedule,true);
    window.addEventListener("transitionend",schedule,true);
    window.addEventListener("animationend",schedule,true);
    notify();
  }
  window.addEventListener("click",event=>{
    if(!enabled || !(event.target instanceof Element))return;
    // App controls still navigate and update their own state. Alt selects their authored labels.
    if(!event.altKey && event.target.closest("a,area,button,input,select,textarea,label,summary,nav,[role=button],[role=tab],[role=link],[role=menuitem],[onclick]")) {schedule();return;}
    const element=event.target.closest("[data-canvas-live-content]");if(!element)return;
    let node;
    if(document.caretPositionFromPoint)node=document.caretPositionFromPoint(event.clientX,event.clientY)?.offsetNode;
    else if(document.caretRangeFromPoint)node=document.caretRangeFromPoint(event.clientX,event.clientY)?.startContainer;
    const candidates=Array.from(targets).filter(([id,target])=>target.element===element && editable(target,id));
    const chosen=candidates.find(([,target])=>target.node===node) ?? candidates[0];
    if(!chosen)return;
    event.preventDefault();event.stopImmediatePropagation();select(chosen[0]);
  },true);
  window.addEventListener("message",event=>{
    if(event.source!==parent || !event.data || event.data.channel!==pageChannel)return;
    const message=event.data;
    if(message.type==="canvas-html-edit-mode" && typeof message.enabled==="boolean") {
      enabled=message.enabled;
      document.documentElement.toggleAttribute("data-canvas-live-editing",enabled);
      lastState=undefined;notify();
    }
    if(message.type==="canvas-html-content-select" && typeof message.id==="string")select(message.id);
    if(message.type==="canvas-html-content-commit") {draftOriginals.clear();originalStyles=new WeakMap();}
    if(message.type==="canvas-html-content-reset" && message.pagePath===path && Array.isArray(message.ids)) {
      for(const id of message.ids) {
        const original=draftOriginals.get(id),target=targets.get(id);
        if(original && target && valid(target)) {
          if(Object.hasOwn(original,"text")){target.node.data=original.text;target.text=original.text;}
          for(const [property,style] of original.styles) {
            if(style.value)target.element.style.setProperty(property,style.value,style.priority);
            else target.element.style.removeProperty(property);
          }
        }
        draftOriginals.delete(id);
      }
      originalStyles=new WeakMap();
      for(const [id,original] of draftOriginals) {
        const target=targets.get(id);if(!target)continue;
        const styles=originalStyles.get(target.element) ?? new Map();
        for(const [property,style] of original.styles)styles.set(property,style);
        originalStyles.set(target.element,styles);
      }
      notify();
    }
    if(message.type==="canvas-html-content-patch" && message.pagePath===path && Array.isArray(message.changes)) {
      for(const change of message.changes) {
        if(!change || typeof change.id!=="string")continue;
        const target=targets.get(change.id);if(!target || !valid(target))continue;
        const original=draftOriginals.get(change.id) ?? {styles:new Map()};
        draftOriginals.set(change.id,original);
        if(typeof change.text==="string" && change.text.length<=100000){if(!Object.hasOwn(original,"text"))original.text=target.node.data;target.node.data=change.text;target.text=change.text;}
        if(change.styles && typeof change.styles==="object")for(const [name,value] of Object.entries(change.styles)) {
          if(!Object.hasOwn(properties,name) || typeof value!=="string" || value.length>512)continue;
          const property=properties[name];
          if(value && !CSS.supports(property,value))continue;
          const styles=originalStyles.get(target.element) ?? new Map();
          if(!styles.has(property))styles.set(property,{value:target.element.style.getPropertyValue(property),priority:target.element.style.getPropertyPriority(property)});
          originalStyles.set(target.element,styles);original.styles.set(property,styles.get(property));
          if(!value)target.element.style.removeProperty(property);
          else target.element.style.setProperty(property,value,"important");
        }
      }
      notify();
    }
  });
  if(document.readyState==="loading")window.addEventListener("DOMContentLoaded",initialize,{once:true});else initialize();
})();`;

/** The trusted wrapper only forwards commands from its host and state from its current page. */
export const HTML_LIVE_CONTENT_HOST_BRIDGE = String.raw`
let editMode=false;
const savedContentPatches=new Map(),draftContentPatches=new Map();
const sendContent=message=>frame.contentWindow?.postMessage({...message,channel:pageChannel},"*");
function mergeContentPatches(store,path,changes) {
  const patches=store.get(path) ?? new Map();
  for(const change of changes) {
    if(!change || typeof change.id!=="string")continue;
    const previous=patches.get(change.id) ?? {id:change.id};
    patches.set(change.id,{...previous,...(typeof change.text==="string"?{text:change.text}:{}),...(change.styles && typeof change.styles==="object"?{styles:{...previous.styles,...change.styles}}:{})});
  }
  store.set(path,patches);
}
window.addEventListener("message",event=>{
  const message=event.data;
  if(!message || typeof message!=="object")return;
  if(event.source===parent && message.channel===hostChannel) {
    if(message.type==="canvas-html-edit-mode" && typeof message.enabled==="boolean") {editMode=message.enabled;sendContent({type:message.type,enabled:editMode});}
    if(message.type==="canvas-html-content-select" && typeof message.id==="string")sendContent({type:message.type,id:message.id});
    if(message.type==="canvas-html-edit-navigate" && typeof message.path==="string" && Object.hasOwn(pages,message.path))show(message.path.split("/").map(encodeURIComponent).join("/"));
    if(message.type==="canvas-html-content-commit") {
      for(const [path,patches] of draftContentPatches)mergeContentPatches(savedContentPatches,path,patches.values());
      draftContentPatches.clear();sendContent({type:message.type});
    }
    if(message.type==="canvas-html-content-reset" && typeof message.pagePath==="string" && Array.isArray(message.ids)) {
      const patches=draftContentPatches.get(message.pagePath);
      if(patches){for(const id of message.ids)patches.delete(id);if(!patches.size)draftContentPatches.delete(message.pagePath);}
      sendContent({type:message.type,pagePath:message.pagePath,ids:message.ids});
    }
    if(message.type==="canvas-html-content-patch" && typeof message.pagePath==="string" && Object.hasOwn(pages,message.pagePath) && Array.isArray(message.changes)) {
      mergeContentPatches(draftContentPatches,message.pagePath,message.changes);
      sendContent({type:message.type,pagePath:message.pagePath,changes:message.changes});
    }
    return;
  }
  if(event.source!==frame.contentWindow || message.channel!==pageChannel)return;
  if(message.type==="canvas-html-ready") {
    sendContent({type:"canvas-html-edit-mode",enabled:editMode});
    const path=frame.dataset.canvasHtmlPath,saved=savedContentPatches.get(path),draft=draftContentPatches.get(path);
    if(saved)sendContent({type:"canvas-html-content-patch",pagePath:path,changes:Array.from(saved.values())});
    sendContent({type:"canvas-html-content-commit"});
    if(draft)sendContent({type:"canvas-html-content-patch",pagePath:path,changes:Array.from(draft.values())});
  }
  if(message.type==="canvas-html-content-state" && message.pagePath===frame.dataset.canvasHtmlPath && Array.isArray(message.ids) && message.ids.every(id=>typeof id==="string")) {
    parent.postMessage({
      type:message.type,
      channel:hostChannel,
      pagePath:message.pagePath,
      ids:message.ids,
      ...(typeof message.selectedId==="string"?{selectedId:message.selectedId}:{}),
      ...(message.selectedElement && typeof message.selectedElement==="object"?{selectedElement:message.selectedElement}:{}),
      ...(message.computedStyles && typeof message.computedStyles==="object"?{computedStyles:message.computedStyles}:{}),
      ...(Array.isArray(message.elements)?{elements:message.elements}:{}),
    },"*");
  }
});`;
