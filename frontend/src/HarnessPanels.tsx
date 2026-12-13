import React, { useState } from 'react';
import MarkdownMessage from './MarkdownMessage';
import {
  MergeIcon,
  PinIcon,
  CriticIcon,
  SparklesIcon,
  FormulaIcon,
  BugIcon,
  DownloadIcon,
  CopyIcon,
  CheckIcon,
  CloseIcon,
  LayersIcon,
  ZapIcon,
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
  return (
    <div
      className="selection-tool intent-bar"
      style={{ left: Math.max(8, Math.min(window.innerWidth - 360, x)), top: Math.max(8, y) }}
      data-testid="intent-selection-bar"
    >
      <button type="button" className="intent-primary" disabled={busy} onPointerDown={e => e.preventDefault()} onClick={onOpenCustom}>
        <SparklesIcon size={12} /> {depthLabel}
      </button>

      {kind === 'formula' && (
        <button
          type="button"
          disabled={busy}
          onPointerDown={e => e.preventDefault()}
          onClick={() => onQuickIntent('请拆解这段公式中每个符号的含义与推导过程', 'formula', false, 'formula')}
          data-testid="intent-formula-btn"
        >
          <FormulaIcon size={12} /> 拆解公式
        </button>
      )}

      {kind === 'code' && (
        <button
          type="button"
          disabled={busy}
          onPointerDown={e => e.preventDefault()}
          onClick={() => onQuickIntent('检查这段代码在边界输入、并发或异常情况下的潜在问题与改进写法', 'code_bug', false, 'code_bug')}
          data-testid="intent-code-bug-btn"
        >
          <BugIcon size={12} /> 检查代码
        </button>
      )}

      {kind === 'general' && (
        <button
          type="button"
          disabled={busy}
          onPointerDown={e => e.preventDefault()}
          onClick={() => onQuickIntent('用直观通俗的例子解释这段话的核心意思与前提条件', 'explain', false, 'ask')}
        >
          <ZapIcon size={12} /> 通俗解释
        </button>
      )}

      <button
        type="button"
        disabled={busy}
        onPointerDown={e => e.preventDefault()}
        onClick={() => onQuickIntent('交叉核验：请独立审视这段表述是否存在隐含前提遗漏、漏洞或不严谨之处', 'critic', true, 'critic')}
        data-testid="intent-critic-btn"
      >
        <CriticIcon size={12} /> 换模型核验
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

  if (patchProposal) {
    return (
      <div className="patch-diff-box" data-testid="patch-diff-preview">
        <div className="patch-diff-head">
          <span>
            <MergeIcon size={12} /> 局部修订预览
          </span>
          <button type="button" onClick={onCancelPatch} aria-label="关闭修订预览">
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
            rows={Math.min(6, Math.max(2, editedText.split('\n').length))}
            value={editedText}
            onChange={e => setEditedText(e.target.value)}
            aria-label="修订后的替换内容"
          />
        </div>
        <div className="patch-summary-row">
          <input
            value={editedSummary}
            onChange={e => setEditedSummary(e.target.value)}
            placeholder="一句话修订说明…"
            aria-label="合流摘要"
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

  return (
    <div className="branch-resolution-bar">
      <button
        type="button"
        className={`res-btn ${resolutionState === 'annotated' ? 'done' : ''}`}
        disabled={busy}
        onClick={onFoldAnnotate}
        title="浓缩为一句批注挂在原句旁，不占用主线上下文"
        data-testid="fold-annotation-btn"
      >
        <PinIcon size={12} />
        <span>{resolutionState === 'annotated' ? '已存批注' : '存为批注'}</span>
      </button>
      <button
        type="button"
        className={`res-btn ${resolutionState === 'merged' ? 'done' : ''}`}
        disabled={busy}
        onClick={onProposePatch}
        title="根据分支结论生成局部修订，原地替换上级片段"
        data-testid="propose-patch-btn"
      >
        <MergeIcon size={12} />
        <span>{resolutionState === 'merged' ? '已合流修订' : '局部修订'}</span>
      </button>
      {resolutionNote && (
        <span className="res-note-hint" title={resolutionNote}>
          {resolutionNote}
        </span>
      )}
    </div>
  );
}

export function TopologyTreePanel({
  open,
  pinnedOpen,
  onToggleOpen,
  onHoverChange,
  navCount,
  tree,
  metrics,
  activeBranchId,
  onSelectBranchNode,
  onOpenDistill,
}: {
  open: boolean;
  pinnedOpen: boolean;
  onToggleOpen: () => void;
  onHoverChange: (inside: boolean) => void;
  navCount: number;
  tree: TreeNodeItem[];
  metrics?: HarnessMetrics;
  activeBranchId: string | null;
  onSelectBranchNode: (node: TreeNodeItem) => void;
  onOpenDistill: () => void;
}) {
  const ordered: TreeNodeItem[] = [];
  const childrenMap = new Map<string, TreeNodeItem[]>();
  for (const node of tree) {
    const key = node.depth === 1 ? '__root__' : node.parent_id;
    const arr = childrenMap.get(key) || [];
    arr.push(node);
    childrenMap.set(key, arr);
  }
  function visit(key: string) {
    for (const item of childrenMap.get(key) || []) {
      ordered.push(item);
      visit(item.id);
    }
  }
  visit('__root__');
  for (const item of tree) {
    if (!ordered.some(o => o.id === item.id)) ordered.push(item);
  }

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
        aria-label="展开对话脉络"
        title="对话脉络与分支树"
      >
        <LayersIcon size={16} aria-hidden="true" />
      </button>

      <div className="trajectory-panel harness-tree-panel">
        <div className="trajectory-title tree-header-bar">
          <span>对话脉络</span>
          <div className="tree-header-right">
            <small>
              {navCount} 问 · {tree.length} 分支
            </small>
            <button type="button" className="tree-collapse-btn" onClick={onToggleOpen} title="收起" aria-label="收起对话脉络">
              ×
            </button>
          </div>
        </div>

        {metrics && metrics.branch_count > 0 && (
          <div className="tree-meta-line" data-testid="harness-metrics-card">
            已隔离 {metrics.saved_percent}% 支线上下文 · 最深 L{metrics.max_depth}
          </div>
        )}

        <div className="trajectory-list tree-node-list">
          {ordered.map(node => {
            const stateBadge =
              node.resolution_state === 'merged'
                ? '已修订'
                : node.resolution_state === 'annotated'
                  ? '批注'
                  : node.branch_kind === 'critic'
                    ? '核验'
                    : `L${node.depth}`;
            return (
              <button
                type="button"
                key={node.id}
                className={`tree-node-btn ${activeBranchId === node.id ? 'active' : ''}`}
                style={{ paddingLeft: `${10 + (node.depth - 1) * 14}px` }}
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
            );
          })}
          {!ordered.length && <p className="side-hint">框选回答中的片段即可展开多级文内分支。</p>}
        </div>

        {tree.length > 0 && (
          <button type="button" className="tree-distill-btn" onClick={onOpenDistill} data-testid="tree-distill-btn">
            <DownloadIcon size={12} /> 导出探索纪要 (.md)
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
            <div className="eyebrow">DOCUMENT · {docType.toUpperCase()}</div>
            <h2>
              <FileIcon size={17} style={{ verticalAlign: '-3px', marginRight: '6px' }} />
              {docTitle}
            </h2>
            <p>已提取 {slices.length} 个文本切片，回答时自动按相关性检索引用。</p>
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
            <h2>导出探索纪要</h2>
            <p>
              已整合主线问答、局部修订与 {metrics?.branch_count || 0} 个文内分支结论。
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
