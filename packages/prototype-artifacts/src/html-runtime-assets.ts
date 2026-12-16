/** Synchronous DOM/CSS URL sinks for canonical offline assets, installed before authored scripts. */
export const HTML_RUNTIME_ASSETS = String.raw`
(() => {
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const virtual = path => new URL(path.split('/').map(encodeURIComponent).join('/'), sourceBase.origin + '/');
  let cssBases;
  const resourceUrl = (path, item) => {
    if (!item.url) {
      const body = item.prepared !== undefined ? item.prepared : item.content;
      item.url = 'data:' + item.type + ';charset=utf-8,' + encodeURIComponent(body);
      if (cssBases && item.type === 'text/css') cssBases.set(item.url, virtual(path));
    }
    return item.url;
  };
  const styleTargets = new WeakMap();
  const baseUri = Object.getOwnPropertyDescriptor(Node.prototype,'baseURI');
  if(baseUri?.get&&baseUri.configurable)Object.defineProperty(Node.prototype,'baseURI',{...baseUri,get(){return (this.ownerDocument||this)===document?sourceBase.href:baseUri.get.call(this);}});
  const fail = message => {
    const error = new TypeError('HTML App asset: ' + message);
    send('canvas-html-runtime-error', {message:error.message.slice(0,1000)});
    throw error;
  };
  function resource(value, base = sourceBase) {
    const raw = String(value).trim();
    if (!raw || raw.startsWith('#') || /^(?:data|blob):/i.test(raw)) return raw;
    let url, path;
    try { url = new URL(raw, base); path = decodeURIComponent(url.pathname.slice(1)); }
    catch { return fail('Invalid local URL ' + JSON.stringify(raw)); }
    if (url.origin !== sourceBase.origin || url.username || url.password || raw.includes('\\')) return fail('External resource is unavailable offline: ' + raw);
    if (path.endsWith('/')) path += 'index.html';
    if (!own(resources, path)) return fail('Missing declared local file ' + JSON.stringify(path));
    if (/\.(?:png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp[34]|webm|ogg|wav)$/i.test(path)) return fail('Binary asset must be embedded as a data URL: ' + path);
    const item = resources[path];
    return resourceUrl(path, item) + url.hash;
  }
  function srcset(value) {
    const text = String(value), candidates = []; let position = 0;
    while (position < text.length) {
      while (position < text.length && /[\s,]/.test(text[position])) position++;
      if (position >= text.length) break;
      const start = position;
      if (/^data:/i.test(text.slice(position, position + 5))) {
        while (position < text.length && !/\s/.test(text[position])) position++;
      } else {
        while (position < text.length && !/[\s,]/.test(text[position])) position++;
      }
      const url = text.slice(start, position);
      let trimmed = url;
      while (trimmed.endsWith(',')) { trimmed = trimmed.slice(0, -1); position--; }
      let descriptor = '';
      if (position < text.length && /\s/.test(text[position])) {
        const from = position;
        let parens = 0;
        while (position < text.length && (parens > 0 || text[position] !== ',')) {
          if (text[position] === '(') parens++;
          else if (text[position] === ')' && parens > 0) parens--;
          position++;
        }
        descriptor = text.slice(from, position);
      }
      if (trimmed) candidates.push(resource(trimmed) + descriptor);
      if (text[position] === ',') position++;
    }
    return candidates.join(', ');
  }
  function unescapeCss(value) {
    return value.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([\s\S]))/gi, (_match, hex, character) => hex ? String.fromCodePoint(parseInt(hex,16) || 65533) : /[\r\n\f]/.test(character) ? '' : character);
  }
  function quotedEnd(text, start) {
    const quote = text[start]; let index = start + 1;
    while (index < text.length) { if (text[index] === '\\') index += 2; else if (text[index++] === quote) return index; else continue; }
    return fail('Unterminated CSS URL string');
  }
  function css(value, base = sourceBase) {
    const text = value == null ? '' : String(value); let result = '', index = 0;
    while (index < text.length) {
      if (text.startsWith('/*', index)) { const end = text.indexOf('*/', index + 2); const next = end < 0 ? text.length : end + 2; result += text.slice(index, next); index = next; continue; }
      const imageSet=/^(?:-webkit-)?image-set\s*\(/i.exec(text.slice(index));
      if(imageSet){
        let cursor=index+imageSet[0].length, depth=1, candidates='', candidateStart=true;
        while(cursor<text.length&&depth){
          const character=text[cursor];
          if(character==='"'||character==="'"){const end=quotedEnd(text,cursor),value=text.slice(cursor+1,end-1);candidates+=depth===1&&candidateStart?JSON.stringify(resource(unescapeCss(value),base)):text.slice(cursor,end);cursor=end;candidateStart=false;continue;}
          if(character==='(')depth++;if(character===')'&&--depth===0)break;
          if(character!==')') { if(character===','&&depth===1)candidateStart=true;else if(!/\s/.test(character))candidateStart=false; }
          candidates+=character;cursor++;
        }
        if(depth)return fail('Unterminated CSS image-set()');
        result+=imageSet[0]+css(candidates,base)+')';index=cursor+1;continue;
      }
      const importMatch = /^@import\s+/i.exec(text.slice(index));
      if (importMatch) {
        result += importMatch[0]; index += importMatch[0].length;
        if (text[index] === '"' || text[index] === "'") { const end = quotedEnd(text,index); result += JSON.stringify(resource(unescapeCss(text.slice(index+1,end-1)),base)); index = end; continue; }
      }
      const match = /^(?:url)\s*\(/i.exec(text.slice(index));
      if (match && (index === 0 || !/[a-z0-9_-]/i.test(text[index-1]))) {
        let cursor = index + match[0].length; while (/\s/.test(text[cursor] || '') && cursor < text.length) cursor++;
        let url;
        if (text[cursor] === '"' || text[cursor] === "'") { const end = quotedEnd(text,cursor); url = text.slice(cursor+1,end-1); cursor = end; while (/\s/.test(text[cursor] || '') && cursor < text.length) cursor++; }
        else { const start = cursor; while (cursor < text.length && text[cursor] !== ')') { if (text[cursor] === '\\') cursor++; cursor++; } url = text.slice(start,cursor).trim(); }
        if (text[cursor] !== ')') return fail('Unterminated CSS url()');
        result += 'url(' + JSON.stringify(resource(unescapeCss(url),base)) + ')'; index = cursor + 1; continue;
      }
      if (text[index] === '"' || text[index] === "'") { const end = quotedEnd(text,index); result += text.slice(index,end); index = end; continue; }
      result += text[index++];
    }
    return result;
  }
  function attribute(element, name, value) {
    const key = String(name).toLowerCase().split(':').pop(), tag = element.localName?.toLowerCase();
    if (key === 'style') return css(value);
    if (key === 'srcset' || key === 'imagesrcset') return srcset(value);
    if (key === 'src' && ['img','source','video','audio','input','track','script'].includes(tag)) return resource(value);
    if (key === 'poster' && tag === 'video') return resource(value);
    if (key === 'href' && ['link','image','feimage','use'].includes(tag)) {
      if (tag === 'use' && String(value) && !String(value).startsWith('#')) return fail('External SVG use must be inlined into the document');
      return resource(value);
    }
    return value;
  }
  const setAttribute = Element.prototype.setAttribute, setAttributeNS = Element.prototype.setAttributeNS;
  Element.prototype.setAttribute = function(name,value) { return setAttribute.call(this,name,attribute(this,name,value)); };
  Element.prototype.setAttributeNS = function(namespace,name,value) { return setAttributeNS.call(this,namespace,name,attribute(this,name,value)); };
  function property(prototype, name, rewrite) {
    if (!prototype) return;
    const descriptor = Object.getOwnPropertyDescriptor(prototype,name);
    if (!descriptor?.set || !descriptor.configurable) return;
    Object.defineProperty(prototype,name,{...descriptor,set(value){const target=styleTargets.get(this)||this;descriptor.set.call(target,rewrite.call(target,value));}});
  }
  for (const [name,fields] of [
    ['HTMLImageElement',['src','srcset']], ['HTMLSourceElement',['src','srcset']], ['HTMLMediaElement',['src']],
    ['HTMLVideoElement',['poster']], ['HTMLInputElement',['src']], ['HTMLTrackElement',['src']], ['HTMLScriptElement',['src']], ['HTMLLinkElement',['href','imageSrcset']],
  ]) for (const field of fields) property(window[name]?.prototype,field,function(value){return attribute(this,field,value);});
  const animatedOwners=new WeakMap();
  for(const name of ['SVGImageElement','SVGFEImageElement','SVGUseElement']){
    const prototype=window[name]?.prototype,descriptor=prototype&&Object.getOwnPropertyDescriptor(prototype,'href');
    if(descriptor?.get&&descriptor.configurable)Object.defineProperty(prototype,'href',{...descriptor,get(){const value=descriptor.get.call(this);animatedOwners.set(value,this);return value;}});
  }
  property(window.SVGAnimatedString?.prototype,'baseVal',function(value){const owner=animatedOwners.get(this);return owner?attribute(owner,'href',value):value;});
  const sheetBase = sheet => {
    const href = (sheet?.href || '').split('#')[0];
    if (!href) return sourceBase;
    if (!cssBases) {
      cssBases = new Map();
      for (const [path, value] of Object.entries(resources)) {
        if (value.type === 'text/css') cssBases.set(resourceUrl(path, value), virtual(path));
      }
    }
    return cssBases.get(href) || sourceBase;
  };
  const cssBase = style => sheetBase((styleTargets.get(style)||style).parentRule?.parentStyleSheet);
  const setProperty = CSSStyleDeclaration.prototype.setProperty;
  CSSStyleDeclaration.prototype.setProperty = function(name,value,priority) { const target=styleTargets.get(this)||this;return setProperty.call(target,name,css(value,cssBase(target)),priority); };
  property(CSSStyleDeclaration.prototype,'cssText',function(value){return css(value,cssBase(this));});
  // CSS named properties are exotic own properties in Chromium, so overriding
  // only CSSStyleDeclaration.prototype cannot intercept style.backgroundImage.
  const styleObjects = new WeakMap();
  const styleMethods = new WeakMap();
  function styleObject(target) {
    if (styleObjects.has(target)) return styleObjects.get(target);
    const proxy = new Proxy(target,{
      get(object,key){const value=Reflect.get(object,key,object);if(typeof value!=='function'||key==='constructor')return value;if(!styleMethods.has(value))styleMethods.set(value,function(...args){return value.apply(styleTargets.get(this)||this,args)});return styleMethods.get(value);},
      set(object,key,value){return Reflect.set(object,key,css(value,cssBase(object)),object);},
    });
    styleObjects.set(target,proxy); styleTargets.set(proxy,target); return proxy;
  }
  for (const name of ['HTMLElement','SVGElement','CSSStyleRule','CSSKeyframeRule','CSSPageRule','CSSFontFaceRule','CSSNestedDeclarations']) {
    const prototype=window[name]?.prototype, descriptor=prototype&&Object.getOwnPropertyDescriptor(prototype,'style');
    if(!descriptor?.get||!descriptor.configurable)continue;
    Object.defineProperty(prototype,'style',{...descriptor,get(){return styleObject(descriptor.get.call(this));},...(descriptor.set?{set(value){descriptor.set.call(this,css(value));}}:{})});
  }
  for (const name of ['insertRule','replace','replaceSync']) {
    const method = CSSStyleSheet.prototype[name]; if (!method) continue;
    CSSStyleSheet.prototype[name] = function(value,...rest) { return method.call(this,css(value,sheetBase(this)),...rest); };
  }
  const inner = Object.getOwnPropertyDescriptor(Element.prototype,'innerHTML');
  function markup(value, context) {
    if (context?.localName?.toLowerCase() === 'style') return css(value);
    const template = document.createElement('template');
    const svg = context?.namespaceURI === 'http://www.w3.org/2000/svg';
    inner.set.call(template,svg ? '<svg>' + String(value) + '</svg>' : String(value));
    const root = svg ? template.content.firstElementChild : template.content;
    const rewriteTree=tree=>{for (const element of tree.querySelectorAll('*')) {
      for (const item of [...element.attributes]) { const rewritten = attribute(element,item.name,item.value); if (rewritten !== item.value) setAttribute.call(element,item.name,rewritten); }
      if (element.localName.toLowerCase() === 'style') element.textContent = css(element.textContent);
      if(element.localName.toLowerCase()==='template')rewriteTree(element.content);
    }};rewriteTree(root);
    return svg ? inner.get.call(root) : inner.get.call(template);
  }
  property(Element.prototype,'innerHTML',function(value){return markup(value,this);});
  property(Element.prototype,'outerHTML',function(value){return markup(value,this.parentElement);});
  property(window.ShadowRoot?.prototype,'innerHTML',function(value){return markup(value,this.host);});
  const adjacent = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function(position,value) { return adjacent.call(this,position,markup(value,/^(?:beforebegin|afterend)$/i.test(position)?this.parentElement:this)); };
  const contextual = Range.prototype.createContextualFragment;
  Range.prototype.createContextualFragment = function(value) { const node=this.startContainer; return contextual.call(this,markup(value,node.nodeType===1?node:node.parentElement)); };
  const textContent = Object.getOwnPropertyDescriptor(Node.prototype,'textContent');
  const isStyleText=node=>node.localName?.toLowerCase()==='style'||node.nodeType===3&&node.parentElement?.localName?.toLowerCase()==='style';
  property(Node.prototype,'textContent',function(value){return isStyleText(this)?css(value):value;});
  property(Node.prototype,'nodeValue',function(value){return isStyleText(this)?css(value):value;});
  property(window.CharacterData?.prototype,'data',function(value){return isStyleText(this)?css(value):value;});
  const appendChild = Node.prototype.appendChild, insertBefore = Node.prototype.insertBefore, replaceChild=Node.prototype.replaceChild;
  function styleChild(parent,node) {
    if (parent.localName?.toLowerCase()==='style' && node.nodeType===3) textContent.set.call(node,css(node.textContent));
    return node;
  }
  Node.prototype.appendChild = function(node){return appendChild.call(this,styleChild(this,node));};
  Node.prototype.insertBefore = function(node,before){return insertBefore.call(this,styleChild(this,node),before);};
  Node.prototype.replaceChild = function(node,before){return replaceChild.call(this,styleChild(this,node),before);};
  for(const name of ['append','prepend','replaceChildren']){
    const method=Element.prototype[name];if(!method)continue;
    Element.prototype[name]=function(...nodes){return method.apply(this,this.localName?.toLowerCase()==='style'?nodes.map(node=>typeof node==='string'?css(node):styleChild(this,node)):nodes);};
  }
})();`;
