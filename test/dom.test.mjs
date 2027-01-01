import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, restoreEngine } from '../src/index.js';

async function fresh(code) {
  const engine = await createEngine({});
  if (code) engine.eval(code);
  return engine;
}
async function roundTrip(engine) {
  const snap = engine.snapshot();
  engine.dispose();
  return restoreEngine(snap, {});
}

test('parser: raw text, RCDATA, optional end tags, entities, comments, malformed', async () => {
  const e = await fresh(`
    document.body.innerHTML = '<script>if (a<b) { x = "</p>"; }</script>' +
      '<style>.a > .b { color: red; }</style>' +
      '<textarea>1 &lt; 2 &amp; 3</textarea><title>T &copy;</title>' +
      '<ul><li>one<li>two<li>three</ul>' +
      '<p>first<p>second<div>block</div>' +
      '<table><tr><td>a<td>b<tr><td>c</table>' +
      '<select><option>red<option selected>blue</select>' +
      '<!-- note --><p>&#65;&#x42; &hellip; &unknown;</p>' +
      '<div><span>mis</div>nested';
  `);
  assert.equal(e.eval('document.querySelector("script").textContent'), 'if (a<b) { x = "</p>"; }');
  assert.equal(e.eval('document.querySelector("style").textContent'), '.a > .b { color: red; }');
  assert.equal(e.eval('document.querySelector("textarea").value'), '1 < 2 & 3');
  assert.equal(e.eval('document.querySelectorAll("li").length'), 3);
  assert.equal(e.eval('document.querySelectorAll("li")[1].textContent'), 'two');
  assert.equal(e.eval('Array.from(document.querySelectorAll("p")).map(p=>p.textContent).join("|")'), 'first|second|AB … &unknown;');
  assert.equal(e.eval('document.querySelectorAll("tbody tr").length'), 2);
  assert.equal(e.eval('document.querySelectorAll("td").length'), 3);
  assert.equal(e.eval('document.querySelector("select").value'), 'blue');
  assert.equal(e.eval('Array.from(document.body.childNodes).some(n => n.nodeType === 8 && n.data === " note ")'), true);
  assert.equal(e.eval('document.body.textContent.includes("misnested")'), true);
  assert.match(e.eval('document.body.innerHTML'), /<!-- note -->/);
  e.dispose();
});

test('selectors: attribute, combinators, pseudos, matches, closest', async () => {
  const e = await fresh(`
    document.body.innerHTML =
      '<div id="app" lang="en-US">' +
      '<ul class="list"><li class="item" data-kind="fruit-apple">a</li>' +
      '<li class="item sel" data-kind="veg">b</li><li class="item">c</li><li></li></ul>' +
      '<p class="note">n1</p><span>s</span><p class="note">n2</p>' +
      '<input type="checkbox" checked><input type="text" disabled>' +
      '</div>';
  `);
  const q = (s) => e.eval(`document.querySelectorAll(${JSON.stringify(s)}).length`);
  assert.equal(q('[data-kind]'), 2);
  assert.equal(q('[data-kind="veg"]'), 1);
  assert.equal(q('[data-kind*="apple"]'), 1);
  assert.equal(q('[data-kind^="fruit"]'), 1);
  assert.equal(q('[data-kind$="ple"]'), 1);
  assert.equal(q('[lang|="en"]'), 1);
  assert.equal(q('[class~="sel"]'), 1);
  assert.equal(q('#app > ul'), 1);
  assert.equal(q('#app > li'), 0);
  assert.equal(q('ul + p'), 1);
  assert.equal(q('ul ~ p'), 2);
  assert.equal(q('li:first-child'), 1);
  assert.equal(q('li:last-child'), 1);
  assert.equal(q('li:nth-child(2)'), 1);
  assert.equal(q('li:nth-child(odd)'), 2);
  assert.equal(q('li:nth-child(2n)'), 2);
  assert.equal(q('p:first-of-type'), 1);
  assert.equal(q('li:empty'), 1);
  assert.equal(q('li:not(.sel)'), 3);
  assert.equal(q(':root'), 1);
  assert.equal(q('input:checked'), 1);
  assert.equal(q('input:disabled'), 1);
  assert.equal(e.eval('document.querySelector("li.sel").matches("li.item.sel")'), true);
  assert.equal(e.eval('document.querySelector("li.sel").closest("#app").id'), 'app');
  assert.equal(e.eval('document.querySelector("ul").matches(":has(> li.sel)")'), true);
  e.dispose();
});

test('forms: values, select, validation, FormData, submit/reset, restore', async () => {
  let e = await fresh(`
    document.body.innerHTML =
      '<form id="f"><input name="email" type="email" required>' +
      '<input name="age" type="number" min="0" max="120">' +
      '<input name="agree" type="checkbox" value="yes">' +
      '<input name="plan" type="radio" value="a"><input name="plan" type="radio" value="b" checked>' +
      '<select name="city"><option value="vic">Victoria</option><option value="ham">Hamilton</option></select>' +
      '<textarea name="note">hello</textarea>' +
      '<button type="submit">Send</button></form>';
    globalThis.form = document.getElementById('f');
    globalThis.events = [];
    form.addEventListener('submit', (ev) => { events.push('submit'); ev.preventDefault(); });
    form.addEventListener('reset', () => events.push('reset'));
  `);
  assert.equal(e.eval('form.elements.length'), 8);
  assert.equal(e.eval('form.checkValidity()'), false);
  assert.equal(e.eval('form.elements[0].validity.valueMissing'), true);
  e.eval('form.elements[0].value = "not-an-email"');
  assert.equal(e.eval('form.elements[0].validity.typeMismatch'), true);
  e.eval('form.elements[0].value = "gb@example.com"; form.elements[1].value = "200"');
  assert.equal(e.eval('form.elements[1].validity.rangeOverflow'), true);
  e.eval('form.elements[1].value = "30"; form.elements[2].click(); form.querySelector("select").value = "ham"');
  assert.equal(e.eval('form.elements[2].checked'), true);
  assert.equal(e.eval('form.checkValidity()'), true);
  assert.equal(
    e.eval('Array.from(new FormData(form).entries()).map(p => p.join("=")).join("&")'),
    'email=gb@example.com&age=30&agree=yes&plan=b&city=ham&note=hello',
  );
  e = await roundTrip(e);
  assert.equal(e.eval('form.elements[0].value'), 'gb@example.com');
  assert.equal(e.eval('form.elements[2].checked'), true);
  assert.equal(e.eval('form.querySelector("select").value'), 'ham');
  assert.equal(e.eval('form.requestSubmit()'), false);
  assert.equal(e.eval('events.join(",")'), 'submit');
  e.eval('form.reset()');
  assert.equal(e.eval('events.join(",")'), 'submit,reset');
  assert.equal(e.eval('form.elements[0].value'), '');
  assert.equal(e.eval('form.querySelector("select").value'), 'vic');
  e.dispose();
});

test('custom elements: define, callbacks, upgrade on parse, state across restore', async () => {
  let e = await fresh(`
    globalThis.log = [];
    class Counter extends HTMLElement {
      static get observedAttributes() { return ['count']; }
      constructor() {
        super();
        this._n = 0;
        this.attachShadow({ mode: 'open' });
        this.shadowRoot.innerHTML = '<button>inc</button><span>0</span>';
        this.shadowRoot.querySelector('button').addEventListener('click', () => {
          this._n++;
          this.shadowRoot.querySelector('span').textContent = String(this._n);
          this.setAttribute('count', String(this._n));
        });
      }
      connectedCallback() { log.push('connected:' + this.id); }
      disconnectedCallback() { log.push('disconnected:' + this.id); }
      attributeChangedCallback(name, oldValue, newValue) { log.push('attr:' + name + ':' + oldValue + '->' + newValue); }
    }
    customElements.define('x-counter', Counter);
    document.body.innerHTML = '<x-counter id="c1" count="0"></x-counter>';
    globalThis.counter = document.getElementById('c1');
  `);
  assert.equal(e.eval('log.join("|")'), 'attr:count:null->0|connected:c1');
  e.eval('counter.shadowRoot.querySelector("button").click()');
  assert.equal(e.eval('counter.getAttribute("count")'), '1');
  e = await roundTrip(e);
  assert.equal(e.eval('counter._n'), 1);
  assert.equal(e.eval('counter.shadowRoot.querySelector("span").textContent'), '1');
  e.eval('counter.shadowRoot.querySelector("button").click()');
  assert.equal(e.eval('counter._n'), 2);
  e.eval('counter.remove()');
  assert.match(e.eval('log.join("|")'), /disconnected:c1/);
  e.dispose();
});

test('shadow DOM: isolation, closed mode, slots, event retargeting', async () => {
  const e = await fresh(`
    document.body.innerHTML = '<div id="host"><span slot="title">Hello</span><p>body text</p></div><div id="closed"></div>';
    globalThis.host = document.getElementById('host');
    globalThis.root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<slot name="title"></slot><slot></slot><button id="inner">go</button>';
    globalThis.closedRoot = document.getElementById('closed').attachShadow({ mode: 'closed' });
    closedRoot.innerHTML = '<em>secret</em>';
    globalThis.seen = [];
    document.addEventListener('ping', (ev) => seen.push('doc:' + ev.target.id));
    root.addEventListener('ping', (ev) => seen.push('shadow:' + ev.target.id));
  `);
  assert.equal(e.eval('document.querySelector("#inner")'), null);
  assert.equal(e.eval('root.querySelector("#inner").textContent'), 'go');
  assert.equal(e.eval('document.getElementById("closed").shadowRoot'), null);
  assert.equal(e.eval('root.querySelector("slot[name=title]").assignedElements()[0].textContent'), 'Hello');
  assert.equal(e.eval('root.querySelectorAll("slot")[1].assignedElements()[0].textContent'), 'body text');
  e.eval('root.querySelector("#inner").dispatchEvent(new CustomEvent("ping", { bubbles: true, composed: true }))');
  assert.equal(e.eval('seen.join("|")'), 'shadow:inner|doc:host');
  e.eval('seen = []; root.querySelector("#inner").dispatchEvent(new CustomEvent("ping", { bubbles: true, composed: false }))');
  assert.equal(e.eval('seen.join("|")'), 'shadow:inner');
  e.dispose();
});

test('events: capture, bubble, stopImmediate, once, preventDefault, focus', async () => {
  const e = await fresh(`
    document.body.innerHTML = '<div id="outer"><button id="inner">x</button></div>';
    globalThis.order = [];
    const outer = document.getElementById('outer');
    const inner = document.getElementById('inner');
    outer.addEventListener('click', () => order.push('capture-outer'), true);
    inner.addEventListener('click', (ev) => { order.push('target-1'); });
    inner.addEventListener('click', (ev) => { order.push('target-2'); ev.stopImmediatePropagation(); });
    inner.addEventListener('click', () => order.push('target-3'));
    outer.addEventListener('click', () => order.push('bubble-outer'));
    inner.click();
    globalThis.onceCount = 0;
    inner.addEventListener('custom', () => onceCount++, { once: true });
    inner.dispatchEvent(new CustomEvent('custom', { bubbles: true, detail: 7 }));
    inner.dispatchEvent(new CustomEvent('custom', { bubbles: true }));
    globalThis.focusLog = [];
    inner.addEventListener('focus', () => focusLog.push('focus'));
    document.addEventListener('focusin', (ev) => focusLog.push('focusin:' + ev.target.id));
    inner.focus();
  `);
  assert.equal(e.eval('order.join(",")'), 'capture-outer,target-1,target-2');
  assert.equal(e.eval('onceCount'), 1);
  assert.equal(e.eval('document.activeElement.id'), 'inner');
  assert.equal(e.eval('focusLog.join(",")'), 'focus,focusin:inner');
  e.eval('document.getElementById("inner").blur()');
  assert.equal(e.eval('document.activeElement === document.body'), true);
  e.dispose();
});

test('DOM APIs: clone, insertAdjacent, dataset, style, computed style', async () => {
  let e = await fresh(`
    document.head.innerHTML = '<style>.card { color: blue; padding: 4px; } #special { color: green; }</style>';
    document.body.innerHTML = '<div id="special" class="card" data-user-id="42" style="margin: 8px"><b>bold</b></div>';
    globalThis.el = document.getElementById('special');
  `);
  assert.equal(e.eval('el.dataset.userId'), '42');
  e.eval('el.dataset.roleName = "admin"');
  assert.equal(e.eval('el.getAttribute("data-role-name")'), 'admin');
  assert.equal(e.eval('el.style.margin'), '8px');
  e.eval('el.style.setProperty("font-weight", "700"); el.style.color = "red"');
  assert.equal(e.eval('el.style.getPropertyValue("font-weight")'), '700');
  // Native CSSOM serializes named computed colors as canonical RGB.
  assert.equal(e.eval('getComputedStyle(el).color'), 'rgb(255, 0, 0)');
  assert.equal(e.eval('getComputedStyle(el).padding'), '4px');
  assert.equal(e.eval('getComputedStyle(el).display'), 'block');
  e.eval('el.insertAdjacentHTML("beforeend", "<i>italic</i>"); el.insertAdjacentHTML("afterbegin", "<u>u</u>")');
  assert.equal(e.eval('el.innerHTML'), '<u>u</u><b>bold</b><i>italic</i>');
  e.eval('globalThis.copy = el.cloneNode(true); copy.id = "copy"; document.body.appendChild(copy)');
  assert.equal(e.eval('copy.innerHTML'), '<u>u</u><b>bold</b><i>italic</i>');
  assert.equal(e.eval('copy.dataset.userId'), '42');
  e = await roundTrip(e);
  assert.equal(e.eval('el.dataset.roleName'), 'admin');
  assert.equal(e.eval('el.style.fontWeight'), '700');
  assert.equal(e.eval('document.getElementById("copy").textContent'), 'ubolditalic');
  e.dispose();
});

test('MutationObserver, TreeWalker, NodeIterator, Range, Selection', async () => {
  let e = await fresh(`
    document.body.innerHTML = '<div id="box"><p>one</p><!--c--><p>two</p></div>';
    globalThis.records = [];
    globalThis.observer = new MutationObserver((recs) => {
      for (const r of recs) records.push(r.type + ':' + (r.attributeName || r.addedNodes.length));
    });
    observer.observe(document.getElementById('box'), { childList: true, attributes: true, subtree: true });
  `);
  e.eval('document.getElementById("box").setAttribute("data-x", "1")');
  e.eval('document.getElementById("box").appendChild(document.createElement("span"))');
  // Microtask delivery runs between evals in the host loop.
  assert.equal(e.eval('records.join("|")'), 'attributes:data-x|childList:1');
  assert.equal(e.eval(`
    const walker = document.createTreeWalker(document.getElementById('box'), NodeFilter.SHOW_ELEMENT);
    const tags = [];
    let n;
    while ((n = walker.nextNode())) tags.push(n.tagName);
    tags.join(',');
  `), 'P,P,SPAN');
  assert.equal(e.eval(`
    const it = document.createNodeIterator(document.getElementById('box'), NodeFilter.SHOW_TEXT);
    const texts = [];
    let t;
    while ((t = it.nextNode())) texts.push(t.data);
    texts.join(',');
  `), 'one,two');
  assert.equal(e.eval(`
    const range = document.createRange();
    const box = document.getElementById('box');
    range.setStart(box, 0);
    range.setEnd(box, 1);
    const sel = document.getSelection();
    sel.addRange(range);
    sel.toString() + '|' + range.commonAncestorContainer.id;
  `), 'one|box');
  e = await roundTrip(e);
  e.eval('document.getElementById("box").setAttribute("data-y", "2")');
  assert.match(e.eval('records.join("|")'), /attributes:data-y/);
  e.dispose();
});

test('document lifecycle, cookie, storage across restore', async () => {
  let now = 1000000;
  let e = await createEngine({ clock: () => now });
  e.eval(`
    globalThis.lifecycle = [];
    document.addEventListener('DOMContentLoaded', () => lifecycle.push('dcl:' + document.readyState));
    window.addEventListener('load', () => lifecycle.push('load:' + document.readyState));
    document.open();
    lifecycle.push('after-open:' + document.readyState);
    document.write('<h1>Title</h1>');
    document.close();
    lifecycle.push('after-close:' + document.readyState);
  `);
  assert.equal(e.eval('lifecycle.join("|")'), 'after-open:loading|dcl:interactive|after-close:interactive');
  e.tick();
  assert.equal(e.eval('lifecycle.join("|")'), 'after-open:loading|dcl:interactive|after-close:interactive|load:complete');
  e.eval(`
    document.cookie = 'session=abc; path=/';
    document.cookie = 'temp=gone; max-age=10';
    localStorage.setItem('theme', 'dark');
    localStorage.count = '3';
    sessionStorage.setItem('tab', 'one');
  `);
  assert.equal(e.eval('document.cookie'), 'session=abc; temp=gone');
  const snap = e.snapshot();
  e.dispose();
  now += 20000;
  e = await restoreEngine(snap, { clock: () => now });
  assert.equal(e.eval('document.cookie'), 'session=abc');
  assert.equal(e.eval('localStorage.getItem("theme")'), 'dark');
  assert.equal(e.eval('localStorage.count'), '3');
  assert.equal(e.eval('sessionStorage.getItem("tab")'), 'one');
  assert.equal(e.eval('document.querySelector("h1").textContent'), 'Title');
  e.dispose();
});

test('event handler IDL properties exist and register listeners', async () => {
  const engine = await createEngine({});
  assert.equal(engine.eval("'onclick' in document.createElement('button')"), true);
  assert.equal(engine.eval("'oninput' in document.createElement('input')"), true);
  assert.equal(engine.eval("document.createElement('button').onclick"), null);
  engine.eval("globalThis.hits=[]; const b=document.createElement('button'); document.body.appendChild(b); b.onclick=()=>hits.push('handler'); globalThis.b=b");
  engine.eval('b.click()');
  assert.deepEqual(engine.eval('hits'), ['handler']);
  engine.eval('b.onclick=null; b.click()');
  assert.deepEqual(engine.eval('hits'), ['handler']);
  engine.eval("b.onclick=()=>hits.push('survived')");
  const snap = engine.snapshotFull();
  const { restoreEngine } = await import('../src/index.js');
  const revived = await restoreEngine(snap, {});
  revived.eval('b.click()');
  assert.equal(revived.eval('hits[hits.length-1]'), 'survived');
});
