import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { createRequire } from 'node:module';

const fromProject = createRequire(import.meta.url);
const fromRehype = createRequire(import.meta.resolve('rehype-katex'));
assert.equal(fromProject('katex/package.json').version, fromRehype('katex/package.json').version, 'KaTeX CSS and renderer must use the same version');

const server = await createServer({server:{middlewareMode:true},appType:'custom'});
try {
  const {default: MarkdownMessage, normalizeMath} = await server.ssrLoadModule('/src/MarkdownMessage.tsx');
  const source = '## 标题\n\n这是 **重点** 和 $x^2$。';
  const anchor = {id:'branch-1',start_offset:0,end_offset:0,quote:'重点',coordinate_type:'raw'};
  const html = renderToStaticMarkup(React.createElement(MarkdownMessage,{content:source,anchors:[anchor]}));
  assert.match(html, /<h2>标题<\/h2>/);
  assert.match(html, /<strong><mark[^>]*data-branch="branch-1"[^>]*>重点<\/mark><\/strong>/);
  assert.match(html, /class="katex"/);
  const latex = String.raw`[ F_n=F\_{n-1}+F\_{n-2}\quad(n\ge 2) ]`;
  const formulaHtml = renderToStaticMarkup(React.createElement(MarkdownMessage,{content:latex}));
  assert.match(formulaHtml, /katex-display/);
  assert.match(renderToStaticMarkup(React.createElement(MarkdownMessage,{content:String.raw`\(1,1,2,\dots\)`})), /class="katex"/);
  const full = String.raw`## 斐波那契数列是什么

[ F_0=0,\quad F_1=1 ]

[ F_n=F\_{n-1}+F\_{n-2}\quad(n\ge 2) ]

[ 0,\ 1,\ 1,\ 2,\ 3,\ 5,\ 8,\ 13,\ 21,\ 34,\ 55,\ 89,\dots ]

也有教材从 (1,1,2,3,5,\dots) 开始。`;
  const fullHtml = renderToStaticMarkup(React.createElement(MarkdownMessage,{content:full}));
  assert.equal((fullHtml.match(/katex-display/g) || []).length, 3);
  assert.equal((fullHtml.match(/class="katex"/g) || []).length, 4);
  assert.doesNotMatch(fullHtml, /katex-error/);
  const matrix = String.raw`$$\boxed{\mathbf{M}=\begin{pmatrix}1&1\\1&0\end{pmatrix}}$$`;
  const matrixHtml = renderToStaticMarkup(React.createElement(MarkdownMessage, { content: matrix }));
  assert.match(matrixHtml, /class="stretchy fbox"/);
  assert.match(matrixHtml, /class="mtable"/);
  assert.doesNotMatch(matrixHtml, /katex-error/);
  assert.equal(normalizeMath('`[ x=1 ]`'), '`[ x=1 ]`');
  assert.equal(normalizeMath('[普通文字](https://example.com)'), '[普通文字](https://example.com)');
  console.log('Markdown, formula and legacy anchor rendering passed');
} finally { await server.close(); }
