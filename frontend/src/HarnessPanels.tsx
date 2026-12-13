import React, { useState } from 'react';
import MarkdownMessage from './MarkdownMessage';
import {
  MergeIcon,
  PinIcon,
  DownloadIcon,
  CopyIcon,
  CheckIcon,
  CloseIcon,
  LayersIcon,
  FileIcon,
} from './Icons';

export type SelectionIntentKind = 'formula' | 'code' | 'general';

export type TreeNodeItem = {
  id: string;
  parent_id: string;
  root_id: string;
  depth: number;
  title: string;
  branch_kind?: string;
  source_message_id: string;
  quote: string;
  resolution_state: 'open' | 'annotated' | 'merged';
  resolution_note: string;
  first_question: string;
  latest_answer_preview: string;
  message_count: number;
};

export type HarnessMetrics = {
  main_chars: number;
  isolated_branch_chars: number;
  merged_note_chars: number;
  saved_chars: number;
  saved_percent: number;
  branch_count: number;
  max_depth: number;
  annotated_count: number;
  merged_count: number;
};

export type AncestorCrumb = {
  id: string;
  parent_id: string | null;
  depth: number;
  title: string;
  label: string;
  quote: string;
};

export type PatchProposal = {
  branch_id: string;
  source_message_id: string;
  old_quote: string;
  proposed_text: string;
  summary: string;
};

export type DocSliceItem = {
  id: string;
  page: number;
  locator: string;
  text: string;
};

export function detectSelectionKind(quote: string, inCodeEl: boolean, inMathEl: boolean): SelectionIntentKind {
  if (inMathEl || /\\[a-zA-Z]+|[∑∫√≈≠≤≥±]|(\b[A-Za-z]_[A-Za-z0-9]+\b)/.test(quote)) return 'formula';
  if (
    inCodeEl ||
    /\b(def |class |function |const |let |return |import |redis|async |await |SELECT |if\s*\(|for\s*\()/i.test(quote) ||
    /[{};()=>]{2,}/.test(quote)
  ) {
    return 'code';
  }
  return 'general';
}

export function IntentSelectionToolbar({
  x,
  y,
  kind,
  depthLabel,
  busy,
  onOpenCustom,
  onQuickIntent,
}: {
  x: number;
  y: number;
  kind: SelectionIntentKind;
  depthLabel: string;
  busy: boolean;
  onOpenCustom: () => void;
  onQuickIntent: (prompt: string, intent: string, useCritic?: boolean, branchKind?: string) => void;
}) {
  const secondary =
    kind === 'formula'
      ? { label: '拆解公式', prompt: '请拆解这段公式中每个符号的含义与推导过程', intent: 'formula', useCritic: false, branchKind: 'formula' }
      : kind === 'code'
        ? { label: '检查代码', prompt: '检查这段代码在边界输入、并发或异常情况下的潜在问题与改进写法', intent: 'code_bug', useCritic: false, branchKind: 'code_bug' }
        : { label: '复核', prompt: '请检查这段表述是否存在遗漏、边界问题或不严谨之处', intent: 'critic', useCritic: true, branchKind: 'critic' };

  return (
    <div
      className="selection-tool intent-bar"
      style={{ left: Math.max(8, Math.min(window.innerWidth - 220, x)), top: Math.max(8, y) }}
      data-testid="intent-selection-bar"
    >
      <button type="button" className="intent-primary" disabled={busy} onPointerDown={e => e.preventDefault()} onClick={onOpenCustom}>
        ✦ {depthLabel}
      </button>
      <span className="intent-divider" aria-hidden="true" />
      <button
        type="button"
        disabled={busy}
        onPointerDown={e => e.preventDefault()}
        onClick={() => onQuickIntent(secondary.prompt, secondary.intent, secondary.useCritic, secondary.branchKind)}
        data-testid="intent-secondary-btn"
      >
        {secondary.label}
      </button>
    </div>
  );
}

export function BranchResolutionBar({
  resolutionState,
  resolutionNote,
  hasCompletedReply,
  busy,
  patchProposal,
  onFoldAnnotate,
  onProposePatch,
  onApplyPatch,
  onCancelPatch,
}: {
  resolutionState?: string;
  resolutionNote?: string;
  hasCompletedReply: boolean;
  busy: boolean;
  patchProposal: PatchProposal | null;
  onFoldAnnotate: () => void;
  onProposePatch: () => void;
  onApplyPatch: (text: string, summary: string) => void;
  onCancelPatch: () => void;
}) {
  const [editedText, setEditedText] = useState('');
  const [editedSummary, setEditedSummary] = useState('');

  React.useEffect(() => {
    if (patchProposal) {
      setEditedText(patchProposal.proposed_text);
      setEditedSummary(patchProposal.summary);
    }
  }, [patchProposal]);

  if (!hasCompletedReply) return null;

  if (!patchProposal) {
    return (
      <div className="branch-quiet-actions" data-testid="branch-quiet-actions">
        <button
          type="button"
          className={`quiet-action-link ${resolutionState === 'annotated' ? 'done' : ''}`}
          disabled={busy}
          onClick={onFoldAnnotate}
          title="将本段结论收拢为批注附在原回答下方，不增加主对话长度"
          data-testid="fold-annotation-btn"
        >
          <PinIcon size={12} /> {resolutionState === 'annotated' ? '已存批注' : '存为批注'}
        </button>
        <span className="quiet-action-dot" aria-hidden="true">·</span>
        <button
          type="button"
          className={`quiet-action-link ${resolutionState === 'merged' ? 'done' : ''}`}
          disabled={busy}
          onClick={onProposePatch}
          title="根据当前问答生成局部修改建议，预览确认后更新到原回答"
          data-testid="propose-patch-btn"
        >
          <MergeIcon size={12} /> {resolutionState === 'merged' ? '已更新原文' : '更新到原文'}
        </button>
        {resolutionNote && (
          <span className="quiet-action-note" title={resolutionNote}>
            {resolutionNote}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="patch-diff-box" data-testid="patch-diff-preview">
      <div className="patch-diff-head">
        <span>
          <MergeIcon size={12} /> 更新原文预览
        </span>
        <button type="button" onClick={onCancelPatch} aria-label="关闭预览">
          <CloseIcon size={13} />
        </button>
      </div>
      <div className="diff-old-block" title="原片段">
        <span className="diff-sign">−</span>
        <div>{patchProposal.old_quote}</div>
      </div>
      <div className="diff-new-block">
        <span className="diff-sign">+</span>
        <textarea
          rows={Math.min(5, Math.max(2, editedText.split('\n').length))}
          value={editedText}
          onChange={e => setEditedText(e.target.value)}
          aria-label="修订后的替换内容"
        />
      </div>
      <div className="patch-summary-row">
        <input
          value={editedSummary}
          onChange={e => setEditedSummary(e.target.value)}
          placeholder="一句话说明…"
          aria-label="修订说明"
        />
        <button type="button" className="secondary compact-btn" onClick={onCancelPatch}>
          取消
        </button>
        <button
          type="button"
          className="primary compact-btn"
          disabled={busy || !editedText.trim()}
          onClick={() => onApplyPatch(editedText, editedSummary)}
          data-testid="confirm-apply-patch"
        >
          <CheckIcon size={12} /> 应用替换
        </button>
      </div>
    </div>
  );
}

export type RootTurnItem = {
  userId: string;
  assistantId?: string;
  question: string;
};

export function TopologyTreePanel({
  open,
  pinnedOpen,
  onToggleOpen,
  onHoverChange,
  rootTurns,
  tree,
  metrics,
  activeBranchId,
  onSelectRootTurn,
  onSelectBranchNode,
  onOpenDistill,
}: {
  open: boolean;
  pinnedOpen: boolean;
  onToggleOpen: () => void;
  onHoverChange: (inside: boolean) => void;
  rootTurns: RootTurnItem[];
  tree: TreeNodeItem[];
  metrics?: HarnessMetrics;
  activeBranchId: string | null;
  onSelectRootTurn: (userId: string) => void;
  onSelectBranchNode: (node: TreeNodeItem) => void;
  onOpenDistill: () => void;
}) {
  const childrenByParent = new Map<string, TreeNodeItem[]>();
  const l1ByMessage = new Map<string, TreeNodeItem[]>();
  const attachedIds = new Set<string>();

  for (const node of tree) {
    if (node.depth === 1) {
      const list = l1ByMessage.get(node.source_message_id) || [];
      list.push(node);
      l1ByMessage.set(node.source_message_id, list);
    } else {
      const list = childrenByParent.get(node.parent_id) || [];
      list.push(node);
      childrenByParent.set(node.parent_id, list);
    }
  }

  function renderBranchSubtree(node: TreeNodeItem): React.ReactNode {
    attachedIds.add(node.id);
    const stateBadge =
      node.resolution_state === 'merged'
        ? '已更新'
        : node.resolution_state === 'annotated'
          ? '批注'
          : node.branch_kind === 'critic'
            ? '复核'
            : node.depth > 1
              ? `第${node.depth}层`
              : '问答';
    const kids = childrenByParent.get(node.id) || [];
    return (
      <div className="tree-branch-wrap" key={node.id}>
        <button
          type="button"
          className={`tree-node-btn ${activeBranchId === node.id ? 'active' : ''}`}
          onClick={() => onSelectBranchNode(node)}
          title={node.quote}
          data-testid={`topology-node-${node.id}`}
        >
          <div className="tree-node-row">
            <span className={`tree-state-pill state-${node.resolution_state}`}>{stateBadge}</span>
            <span className="trajectory-text">{node.first_question || node.title}</span>
          </div>
          {node.resolution_note && <small className="tree-node-note">{node.resolution_note}</small>}
        </button>
        {kids.length > 0 && <div className="tree-children">{kids.map(renderBranchSubtree)}</div>}
      </div>
    );
  }

  const rootRendered = rootTurns.map((turn, idx) => {
    const l1Nodes = turn.assistantId ? l1ByMessage.get(turn.assistantId) || [] : [];
    return (
      <div className="tree-root-group" key={turn.userId}>
        <button
          type="button"
          className="tree-root-btn"
          onClick={() => onSelectRootTurn(turn.userId)}
          title={turn.question}
        >
          <span className="tree-root-index">{idx + 1}</span>
          <span className="trajectory-text">{turn.question}</span>
        </button>
        {l1Nodes.length > 0 && <div className="tree-children">{l1Nodes.map(renderBranchSubtree)}</div>}
      </div>
    );
  });

  const orphanNodes = tree.filter(n => n.depth === 1 && !attachedIds.has(n.id));

  return (
    <aside
      className={`trajectory harness-trajectory ${open || pinnedOpen ? 'expanded' : ''}`}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      data-testid="topology-tree-aside"
    >
      <button
        type="button"
        className="trajectory-toggle"
        onClick={onToggleOpen}
        aria-label="展开提问导航"
        title="思考脉络与提问导航"
      >
        <LayersIcon size={16} aria-hidden="true" />
      </button>

      <div className="trajectory-panel harness-tree-panel">
        <div className="trajectory-title tree-header-bar">
          <span>思考脉络</span>
          <div className="tree-header-right">
            <small>
              {rootTurns.length} 主问 · {tree.length} 分支
            </small>
            <button type="button" className="tree-collapse-btn" onClick={onToggleOpen} title="收起" aria-label="收起思考脉络">
              ×
            </button>
          </div>
        </div>

        {metrics && metrics.branch_count > 0 && (
          <div className="tree-meta-line" data-testid="harness-metrics-card">
            已收拢 {metrics.branch_count} 条分支（最深 {metrics.max_depth} 层 · 主线精简 {metrics.saved_percent}%）
          </div>
        )}

        <div className="trajectory-list tree-node-list">
          {rootRendered}
          {orphanNodes.length > 0 && <div className="tree-children">{orphanNodes.map(renderBranchSubtree)}</div>}
          {!rootTurns.length && !tree.length && <p className="side-hint">提问后可在这里查看完整脉络并快速跳转。</p>}
        </div>

        {(rootTurns.length > 0 || tree.length > 0) && (
          <button type="button" className="tree-distill-btn" onClick={onOpenDistill} data-testid="tree-distill-btn">
            <DownloadIcon size={12} /> 导出笔记
          </button>
        )}
      </div>
    </aside>
  );
}

export function SourceSliceDrawer({
  docTitle,
  docType,
  slices,
  highlightLocator,
  onClose,
}: {
  docTitle: string;
  docType: string;
  slices: DocSliceItem[];
  highlightLocator?: string;
  onClose: () => void;
}) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal slice-drawer-modal" onMouseDown={e => e.stopPropagation()} data-testid="source-slice-modal">
        <div className="modal-heading">
          <div>
            <div className="eyebrow">DOCUMENT PREVIEW</div>
            <h2>
              <FileIcon size={17} style={{ verticalAlign: '-3px', marginRight: '6px' }} />
              {docTitle}
            </h2>
            <p>共提取 {slices.length} 段参考内容，提问时将自动检索相关片段。</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭原文预览">
            ×
          </button>
        </div>
        <div className="slice-list">
          {slices.map(s => {
            const highlighted = highlightLocator && s.locator.includes(highlightLocator);
            return (
              <div key={s.id} className={`slice-card ${highlighted ? 'highlighted' : ''}`}>
                <div className="slice-head">
                  <strong>{s.locator}</strong>
                  <span>{s.text.length} 字</span>
                </div>
                <pre className="slice-pre">{s.text}</pre>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function SessionDistillModal({
  title,
  markdown,
  metrics,
  onClose,
}: {
  title: string;
  markdown: string;
  metrics?: HarnessMetrics;
  onClose: () => void;
}) {
  const [rawMode, setRawMode] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  }

  function downloadMd() {
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.replace(/[^\w\u4e00-\u9fff-]+/g, '-').slice(0, 40) || 'granuler-notes'}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal distill-modal" onMouseDown={e => e.stopPropagation()} data-testid="distill-modal">
        <div className="modal-heading">
          <div>
            <div className="eyebrow">EXPORT NOTES</div>
            <h2>导出笔记</h2>
            <p>
              已整理主对话与 {metrics?.branch_count || 0} 条文内问答。
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭导出弹窗">
            ×
          </button>
        </div>

        <div className="distill-toolbar">
          <div className="distill-tabs">
            <button type="button" className={!rawMode ? 'active' : ''} onClick={() => setRawMode(false)}>
              预览
            </button>
            <button type="button" className={rawMode ? 'active' : ''} onClick={() => setRawMode(true)}>
              Markdown
            </button>
          </div>
          <div className="distill-actions">
            <button type="button" className="secondary compact-btn" onClick={copyAll}>
              {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />} {copied ? '已复制' : '复制'}
            </button>
            <button type="button" className="primary compact-btn" onClick={downloadMd} data-testid="download-distill-md">
              <DownloadIcon size={12} /> 下载 .md
            </button>
          </div>
        </div>

        <div className="distill-body">
          {rawMode ? <pre className="slice-pre">{markdown}</pre> : <div className="markdown"><MarkdownMessage content={markdown} /></div>}
        </div>
      </div>
    </div>
  );
}
