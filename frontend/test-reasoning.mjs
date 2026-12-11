import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createServer } from 'vite';

const dom = new JSDOM('<!doctype html><div id="root"></div>', {url:'http://localhost'});
let contentHeight = 200;
Object.defineProperty(dom.window.HTMLElement.prototype,'scrollHeight',{configurable:true,get(){return contentHeight;}});
Object.defineProperty(dom.window.HTMLElement.prototype,'clientHeight',{configurable:true,get(){return 100;}});
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.navigator = dom.window.navigator;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const {createRoot} = await import('react-dom/client');
const server = await createServer({server:{middlewareMode:true},appType:'custom'});
const root = createRoot(document.getElementById('root'));
try {
  const {default: ReasoningSummary} = await server.ssrLoadModule('/src/ReasoningSummary.tsx');
  await act(async()=>root.render(React.createElement(ReasoningSummary,{text:'第一段\n\n第二段',kind:'content'})));
  const buttons=()=>Array.from(document.querySelectorAll('button'));
  assert.ok(document.querySelector('.reasoning-content.preview'));
  assert.deepEqual(buttons().map(button=>button.textContent),['展开']);
  await act(async()=>buttons()[0].click());
  assert.equal(document.querySelector('.reasoning-content.preview'),null);
  // Streaming updates must preserve the user's expanded state.
  await act(async()=>root.render(React.createElement(ReasoningSummary,{text:'第一段\n\n第二段\n\n持续生成',kind:'content'})));
  assert.equal(buttons()[0].textContent,'收起');
  assert.match(document.querySelector('.reasoning-content').textContent,/持续生成/);
  await act(async()=>buttons()[0].click());
  assert.equal(document.querySelector('.reasoning-content').hidden,true);
  assert.equal(document.querySelector('.reasoning-content').textContent,'');
  assert.equal(buttons()[0].textContent,'展开');
  await act(async()=>buttons()[0].click());
  assert.match(document.querySelector('.reasoning-content').textContent,/持续生成/);
  await act(async()=>root.render(React.createElement(ReasoningSummary,{key:'short',text:'简短内容'})));
  contentHeight=50;
  await act(async()=>root.render(React.createElement(ReasoningSummary,{key:'short',text:'简短内容。'})));
  assert.deepEqual(buttons().map(button=>button.textContent),['收起']);
  await act(async()=>buttons()[0].click());
  assert.equal(document.querySelector('.reasoning-content').textContent,'');
  assert.deepEqual(buttons().map(button=>button.textContent),['展开']);
  await act(async()=>root.render(React.createElement(ReasoningSummary,{key:'tools',text:'正在思考',kind:'content',events:[{id:'1',area:'reasoning',kind:'search',status:'complete',count:3}]})));
  assert.match(document.querySelector('.reasoning-content').textContent,/找到 3 条结果/);
  console.log('Reasoning expand, collapse and streaming updates passed');
} finally {
  await act(async()=>root.unmount());
  await server.close();
  dom.window.close();
}
