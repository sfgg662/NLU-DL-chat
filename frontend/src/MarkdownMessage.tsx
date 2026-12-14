import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

export type TextAnchor = {
  id: string;
  start_offset: number;
  end_offset: number;
  quote: string;
  coordinate_type?: string;
  resolution_state?: string;
  resolution_note?: string;
  branch_kind?: string;
};
type Node = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: Node[] };

// Models commonly emit LaTeX delimiters that Markdown would interpret as escapes.
// Only treat bare brackets/parentheses as math when their contents look mathematical.
export function normalizeMath(source: string): string {
  const normalize = (part: string) => {
    const clean = (s: string) => s.replace(/\\_/g, '_').trim();
    const protectedMath: string[] = [];
    const keep = (value: string) => `\uE000${protectedMath.push(value) - 1}\uE001`;
    part = part.replace(/\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+\$/g, keep);
    part = part.replace(/\\\[([\s\S]*?)\\\]/g, (_, body: string) => keep(`\n\n$$\n${clean(body)}\n$$\n\n`));
    part = part.replace(/\\\(([^\n]*?)\\\)/g, (_, body: string) => keep(`$${clean(body)}$`));
    part = part.replace(/^\s*\[\s*([^\n]+?)\s*\]\s*$/gm, (match, body: string) =>
      /\\[A-Za-z]+|[=^_]/.test(body) ? keep(`\n\n$$\n${clean(body)}\n$$\n\n`) : match
    );
    part = part.replace(/\(([^()\n]*\\[a-zA-Z]+[^()\n]*)\)/g, (_, body: string) => keep(`$${clean(body)}$`));
    return part.replace(/\uE000(\d+)\uE001/g, (_, index: string) => protectedMath[Number(index)]);
  };
  // Do not reinterpret fenced or inline code, including unfinished streamed fences.
  return source
    .split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : normalize(part)))
    .join('');
}

// Offsets use the concatenated text nodes, matching Range.toString() in the DOM.
function highlight(anchors: TextAnchor[]) {
  return () => (tree: Node) => {
    let all = '';
    const collect = (node: Node) => {
      if (node.type === 'text') all += node.value || '';
      else node.children?.forEach(collect);
    };
    collect(tree);
    const spans = anchors.flatMap(a => {
      let start = a.start_offset;
      if (all.slice(start, a.end_offset) !== a.quote) {
        start = all.indexOf(a.quote);
        if (start < 0 || all.indexOf(a.quote, start + 1) >= 0) return [];
      }
      return [{ ...a, start_offset: start, end_offset: start + a.quote.length }];
    });
    let offset = 0;
    const walk = (node: Node) => {
      if (!node.children) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text') {
          walk(child);
          return [child];
        }
        const value = child.value || '',
          start = offset,
          end = start + value.length;
        offset = end;
        const points = [
          ...new Set([
            start,
            end,
            ...spans.flatMap(a => [Math.max(start, Math.min(end, a.start_offset)), Math.max(start, Math.min(end, a.end_offset))]),
          ]),
        ].sort((a, b) => a - b);
        return points.slice(0, -1).map((p, i) => {
          const q = points[i + 1],
            active = spans.filter(a => a.start_offset <= p && a.end_offset >= q);
          const text: Node = { type: 'text', value: value.slice(p - start, q - start) };
          if (!active.length) return text;
          const top = active[0];
          const props: Record<string, unknown> = {
            'data-branch': top.id,
            'data-branches': active.map(a => a.id).join(' '),
            title: top.resolution_note ? `📌 ${top.resolution_note}（点击展开）` : '点击查看文内问答',
          };
          if (top.resolution_state && top.resolution_state !== 'open') {
            props['data-resolution'] = top.resolution_state;
          }
          return {
            type: 'element',
            tagName: 'mark',
            properties: props,
            children: [text],
          };
        });
      });
    };
    walk(tree);
  };
}

export default function MarkdownMessage({ content, anchors = [] }: { content: string; anchors?: TextAnchor[] }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeKatex, { output: 'html' }], highlight(anchors)]}
      components={{
        a: ({ children, ...props }) => (
          <a {...props} target="_blank" rel="noreferrer">
            {children}
          </a>
        ),
      }}
    >
      {normalizeMath(content)}
    </ReactMarkdown>
  );
}
