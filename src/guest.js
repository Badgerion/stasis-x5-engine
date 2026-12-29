// Guest-side bootstrap source. Everything defined here lives inside the
// snapshotable QuickJS heap, so a snapshot captures DOM, listeners, timers,
// and application state together. The host only supplies __stasisNow().
export const GUEST_BOOTSTRAP = String.raw`
'use strict';
// ---- Timers: guest queue, host clock ----
globalThis.__stasisTimers = [];
globalThis.__stasisTimerSeq = 1;
function __stasisSchedule(fn, ms, interval, args) {
  const id = globalThis.__stasisTimerSeq++;
  const delay = Math.max(0, Number(ms) || 0);
  globalThis.__stasisTimers.push({ id, fn, args, due: __stasisNow() + delay, interval: interval ? Math.max(1, delay) : 0 });
  return id;
}
globalThis.setTimeout = function (fn, ms) { return __stasisSchedule(fn, ms, false, Array.prototype.slice.call(arguments, 2)); };
globalThis.setInterval = function (fn, ms) { return __stasisSchedule(fn, ms, true, Array.prototype.slice.call(arguments, 2)); };
globalThis.clearTimeout = function (id) { globalThis.__stasisTimers = globalThis.__stasisTimers.filter(t => t.id !== id); };
globalThis.clearInterval = globalThis.clearTimeout;
globalThis.__stasisRunTimers = function () {
  let fired = 0;
  for (let guard = 0; guard < 10000; guard++) {
    const now = __stasisNow();
    const due = globalThis.__stasisTimers.filter(t => t.due <= now).sort((a, b) => a.due - b.due || a.id - b.id)[0];
    if (!due) break;
    if (due.interval) due.due = now + due.interval;
    else globalThis.__stasisTimers = globalThis.__stasisTimers.filter(t => t.id !== due.id);
    due.fn.apply(null, due.args);
    fired++;
  }
  return fired;
};

// ---- Guest DOM v0 ----
const VOID_TAGS = { AREA:1, BASE:1, BR:1, COL:1, EMBED:1, HR:1, IMG:1, INPUT:1, LINK:1, META:1, SOURCE:1, TRACK:1, WBR:1 };
function escapeText(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escapeAttr(s) { return escapeText(s).replace(/"/g, '&quot;'); }
function decodeEntities(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
class StasisNode {
  constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = []; this._listeners = {}; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get nextSibling() { if (!this.parentNode) return null; const i = this.parentNode.childNodes.indexOf(this); return this.parentNode.childNodes[i + 1] || null; }
  get previousSibling() { if (!this.parentNode) return null; const i = this.parentNode.childNodes.indexOf(this); return this.parentNode.childNodes[i - 1] || null; }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this; this.childNodes.push(child); return child;
  }
  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(child); else this.childNodes.splice(i, 0, child);
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i < 0) throw new Error('NotFoundError: node is not a child');
    this.childNodes.splice(i, 1); child.parentNode = null; return child;
  }
  replaceChild(next, old) { this.insertBefore(next, old); this.removeChild(old); return old; }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  removeEventListener(type, fn) { const l = this._listeners[type] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
  dispatchEvent(event) {
    if (typeof event === 'string') event = { type: event };
    if (!event.target) event.target = this;
    event.currentTarget = this;
    if (event.bubbles === undefined) event.bubbles = true;
    let stopped = false;
    event.stopPropagation = function () { stopped = true; };
    event.preventDefault = event.preventDefault || function () { event.defaultPrevented = true; };
    let node = this;
    while (node) {
      event.currentTarget = node;
      const list = (node._listeners[event.type] || []).slice();
      for (const fn of list) fn.call(node, event);
      if (stopped || !event.bubbles) break;
      node = node.parentNode;
    }
    return !event.defaultPrevented;
  }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(value) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (value !== '' && value !== null && value !== undefined) this.appendChild(new StasisText(String(value)));
  }
}
class StasisText extends StasisNode {
  constructor(data) { super(3); this.data = String(data); this.nodeName = '#text'; }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}
class StasisElement extends StasisNode {
  constructor(tag) {
    super(1);
    this.tagName = String(tag).toUpperCase();
    this.nodeName = this.tagName;
    this._attrs = {};
    this.style = {};
    this.ownerDocument = null;
  }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  get id() { return this._attrs.id || ''; }
  set id(v) { this._attrs.id = String(v); }
  get className() { return this._attrs.class || ''; }
  set className(v) { this._attrs.class = String(v); }
  get classList() {
    const el = this;
    const read = () => (el._attrs.class || '').split(/\s+/).filter(Boolean);
    const write = (list) => { el._attrs.class = list.join(' '); };
    return {
      add(...names) { const l = read(); for (const n of names) if (!l.includes(n)) l.push(n); write(l); },
      remove(...names) { write(read().filter(n => !names.includes(n))); },
      contains(name) { return read().includes(name); },
      toggle(name) { const l = read(); const i = l.indexOf(name); if (i >= 0) { l.splice(i, 1); write(l); return false; } l.push(name); write(l); return true; },
    };
  }
  setAttribute(name, value) { this._attrs[String(name).toLowerCase()] = String(value); }
  getAttribute(name) { const v = this._attrs[String(name).toLowerCase()]; return v === undefined ? null : v; }
  hasAttribute(name) { return String(name).toLowerCase() in this._attrs; }
  removeAttribute(name) { delete this._attrs[String(name).toLowerCase()]; }
  matches(selector) { return matchSimple(this, selector.trim()); }
  querySelector(selector) { return queryAll(this, selector)[0] || null; }
  querySelectorAll(selector) { return queryAll(this, selector); }
  get innerHTML() { return this.childNodes.map(serializeNode).join(''); }
  set innerHTML(html) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    for (const node of parseHTML(String(html), this.ownerDocument)) this.appendChild(node);
  }
  click() { this.dispatchEvent({ type: 'click', bubbles: true }); }
}
function serializeNode(node) {
  if (node.nodeType === 3) return escapeText(node.data);
  const tag = node.tagName.toLowerCase();
  const attrs = Object.keys(node._attrs).map(k => ' ' + k + '="' + escapeAttr(node._attrs[k]) + '"').join('');
  if (VOID_TAGS[node.tagName]) return '<' + tag + attrs + '>';
  return '<' + tag + attrs + '>' + node.childNodes.map(serializeNode).join('') + '</' + tag + '>';
}
function matchSimple(el, simple) {
  if (!simple || el.nodeType !== 1) return false;
  // Supports: tag, #id, .class, tag#id, tag.class, .a.b, *
  let rest = simple;
  const tagMatch = rest.match(/^(\*|[a-zA-Z][\w-]*)/);
  if (tagMatch) {
    if (tagMatch[1] !== '*' && el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }
  const parts = rest.match(/([#.])([\w-]+)/g) || [];
  if (parts.join('') !== rest) return false;
  for (const part of parts) {
    if (part[0] === '#') { if (el.id !== part.slice(1)) return false; }
    else if (!el.classList.contains(part.slice(1))) return false;
  }
  return true;
}
function descendants(root, out) {
  for (const child of root.childNodes) {
    if (child.nodeType === 1) { out.push(child); descendants(child, out); }
  }
  return out;
}
function queryAll(root, selector) {
  // Descendant combinator only, comma groups. No child/sibling/attribute selectors in v0.
  const results = [];
  for (const group of String(selector).split(',')) {
    const steps = group.trim().split(/\s+/).filter(Boolean);
    if (!steps.length) continue;
    let current = [root];
    for (const step of steps) {
      const next = [];
      for (const base of current) {
        for (const el of descendants(base, [])) if (matchSimple(el, step) && !next.includes(el)) next.push(el);
      }
      current = next;
    }
    for (const el of current) if (!results.includes(el)) results.push(el);
  }
  return results;
}
// Minimal HTML parser: elements, quoted/unquoted/boolean attributes, text,
// comments skipped, void tags, self-closing. No raw-text script/style
// handling, no optional-end-tag inference (li/p auto-close), no entities
// beyond the common five. Documented v0 subset.
function parseHTML(html, doc) {
  const roots = [];
  const stack = [];
  const attach = (node) => {
    if (stack.length) stack[stack.length - 1].appendChild(node);
    else roots.push(node);
  };
  let i = 0;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i] === '<') {
      const close = html.slice(i).match(/^<\/\s*([a-zA-Z][\w-]*)\s*>/);
      if (close) {
        const tag = close[1].toUpperCase();
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].tagName === tag) { stack.length = s; break; }
        }
        i += close[0].length;
        continue;
      }
      const open = html.slice(i).match(/^<([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/);
      if (open) {
        const el = new StasisElement(open[1]);
        el.ownerDocument = doc || null;
        const attrSrc = open[2] || '';
        const attrRe = /([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
        let m;
        while ((m = attrRe.exec(attrSrc)) !== null) {
          const value = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
          el.setAttribute(m[1], decodeEntities(value));
        }
        attach(el);
        if (!open[3] && !VOID_TAGS[el.tagName]) stack.push(el);
        i += open[0].length;
        continue;
      }
    }
    const nextLt = html.indexOf('<', i + 1);
    const text = html.slice(i, nextLt < 0 ? html.length : nextLt);
    if (text) attach(new StasisText(decodeEntities(text)));
    i = nextLt < 0 ? html.length : nextLt;
  }
  return roots;
}
class StasisDocument extends StasisNode {
  constructor() {
    super(9);
    this.nodeName = '#document';
    this.documentElement = new StasisElement('html');
    this.head = new StasisElement('head');
    this.body = new StasisElement('body');
    this.documentElement.ownerDocument = this;
    this.head.ownerDocument = this;
    this.body.ownerDocument = this;
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag) { const el = new StasisElement(tag); el.ownerDocument = this; return el; }
  createElementNS(ns, tag) { return this.createElement(tag); }
  createTextNode(data) { return new StasisText(data); }
  getElementById(id) { return descendants(this, []).find(el => el.id === id) || null; }
  querySelector(selector) { return queryAll(this, selector)[0] || null; }
  querySelectorAll(selector) { return queryAll(this, selector); }
}
globalThis.document = new StasisDocument();
globalThis.window = globalThis;
globalThis.Node = StasisNode;
globalThis.Element = StasisElement;
globalThis.HTMLElement = StasisElement;
globalThis.Text = StasisText;
globalThis.__stasisDomVersion = '0';
'stasis-guest-ready';
`;
