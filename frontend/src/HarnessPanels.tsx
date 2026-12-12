import React, { useState } from 'react';
import MarkdownMessage from './MarkdownMessage';
import {
  BranchIcon,
  MergeIcon,
  PinIcon,
  CriticIcon,
  SparklesIcon,
  FormulaIcon,
  BugIcon,
  CodeIcon,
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
      style={{ left: Math.max(8, Math.min(window.innerWidth - 440, x)), top: Math.max(8, y) }}
      data-testid="intent-selection-bar"
    >
      <button type="button" className="intent-primary" disabled={busy} onPointerDown={e => e.preventDefault()} onClick={onOpenCustom}>
        <SparklesIcon size={13} /> {depthLabel}
      </button>

      {kind === 'formula' && (
        <button
          type="button"
          disabled={busy}
          onPointerDown={e => e.preventDefault()}
          onClick={() => onQuickIntent('请拆解这段公式中每个符号的含义、单位与直觉推导过程', 'formula', false, 'formula')}
          data-testid="intent-formula-btn"
        >
          <FormulaIcon size={13} /> 拆解符号与推导
        </button>
      )}

      {kind === 'code' && (
        <>
          <button
            type="button"
            disabled={busy}
            onPointerDown={e => e.preventDefault()}
            onClick={() => onQuickIntent('检查这段代码在高并发、边界输入或异常情况下的潜在 Bug 与改进写法', 'code_bug', false, 'code_bug')}
            data-testid="intent-code-bug-btn"
          >
            <BugIcon size={13} /> 查并发/边界 Bug
          </button>
          <button
            type="button"
            disabled={busy}
            onPointerDown={e => e.preventDefault()}
            onClick={() => onQuickIntent('逐行讲清楚这段代码的执行流程与设计意图', 'explain', false, 'ask')}
          >
            <CodeIcon size={13} /> 逐行讲透
          </button>
        </>
      )}

      {kind === 'general' && (
        <button
          type="button"
          disabled={busy}
          onPointerDown={e => e.preventDefault()}
          onClick={() => onQuickIntent('用直观通俗的例子解释这段话的核心意思与前提条件', 'explain', false, 'ask')}
        >
          <ZapIcon size={13} /> 通俗举例拆解
        </button>
      )}

      <button
        type="button"
        className="intent-critic"
        disabled={busy}
        onPointerDown={e => e.preventDefault()}
        onClick={() => onQuickIntent('⚖️ 交叉核验：请独立审视这段表述是否存在隐含前提遗漏、漏洞或不严谨之处', 'critic', true, 'critic')}
        data-testid="intent-critic-btn"
      >
        <CriticIcon size={13} /> 换模型挑刺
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
            <MergeIcon size={13} /> 局部修订主回答预览（仅替换锚定片段，不污染主线历史）
          </span>
          <button type="button" onClick={onCancelPatch} aria-label="关闭修订预览">
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="diff-old-block" title="原片段">
          <span className="diff-sign">−</span>
          <div>{patchProposal.old_quote}</div>
        </div>
        <div className="diff-new-block">
          <span className="diff-sign">+</span>
          <textarea
            rows={Math.min(7, Math.max(2, editedText.split('\n').length))}
            value={editedText}
            onChange={e => setEditedText(e.target.value)}
            aria-label="修订后的替换内容"
          />
        </div>
        <div className="patch-summary-row">
          <input
            value={editedSummary}
            onChange={e => setEditedSummary(e.target.value)}
            placeholder="注入主线记忆的一句话摘要…"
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
            <CheckIcon size={13} /> 确认替换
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
        title="浓缩为一句小批注挂在原句旁，零主线 Token 占用"
        data-testid="fold-annotation-btn"
      >
        <PinIcon size={12} />
        <span>{resolutionState === 'annotated' ? '已折叠批注（更新）' : '折叠为行内批注'}</span>
      </button>
      <button
        type="button"
        className={`res-btn merge ${resolutionState === 'merged' ? 'done' : ''}`}
        disabled={busy}
        onClick={onProposePatch}
        title="根据分支讨论生成局部红绿 Diff，原地修正上级回复"
        data-testid="propose-patch-btn"
      >
        <MergeIcon size={12} />
        <span>{resolutionState === 'merged' ? '已合流修订（再次生成）' : '合流局部修订'}</span>
      </button>
      {resolutionNote && (
        <span className="res-note-hint" title={resolutionNote}>
          {resolutionState === 'merged' ? '🔀 ' : '📌 '}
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
  // Order tree hierarchically (DFS by parent_id)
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
  // Append any remaining nodes whose parent wasn't visited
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
        aria-label="展开提问导航"
        title="思考拓扑树与 Harness 统计"
      >
        <LayersIcon size={17} aria-hidden="true" />
        <span>思考树 {tree.length ? `(${tree.length})` : ''}</span>
      </button>

      <div className="trajectory-panel harness-tree-panel">
        <div className="trajectory-title tree-header-bar">
          <span>✦ 思考拓扑树</span>
          <div className="tree-header-right">
            <small>
              {navCount} 问 · {tree.length} 分支
            </small>
            <button type="button" className="tree-collapse-btn" onClick={onToggleOpen} title="收起思考树" aria-label="收起思考树">
              收起 ▸
            </button>
          </div>
        </div>

        {metrics && (
          <div className="harness-meter-card" data-testid="harness-metrics-card">
            <div className="meter-top">
              <span>Harness 上下文净化</span>
              <strong>{metrics.saved_percent > 0 ? `省 ${metrics.saved_percent}%` : '主线纯净'}</strong>
            </div>
            <div className="meter-bar">
              <div className="meter-fill" style={{ width: `${Math.min(100, Math.max(8, metrics.saved_percent || 12))}%` }} />
            </div>
            <div className="meter-stats">
              <span>主线 {metrics.main_chars} 字</span>
              <span>已隔离支线 {metrics.isolated_branch_chars} 字</span>
              <span>最深 L{metrics.max_depth || 0}</span>
            </div>
          </div>
        )}

        <div className="trajectory-list tree-node-list">
          {ordered.map(node => {
            const stateBadge =
              node.resolution_state === 'merged'
                ? '🔀 已合流'
                : node.resolution_state === 'annotated'
                  ? '📌 已批注'
                  : node.branch_kind === 'critic'
                    ? '⚖️ 挑刺'
                    : `L${node.depth}`;
            return (
              <button
                type="button"
                key={node.id}
                className={`tree-node-btn depth-${Math.min(4, node.depth)} ${activeBranchId === node.id ? 'active' : ''}`}
                style={{ paddingLeft: `${10 + (node.depth - 1) * 16}px` }}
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
          {!ordered.length && <p className="side-hint">框选长回答中的任意片段发起文内提问，这里会实时生长出多级思考树。</p>}
        </div>

        {tree.length > 0 && (
          <button type="button" className="tree-distill-btn" onClick={onOpenDistill} data-testid="tree-distill-btn">
            <SparklesIcon size={13} /> 一键收束本轮探索纪要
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
            <div className="eyebrow">SOURCE GROUNDING · {docType.toUpperCase()}</div>
            <h2>
              <FileIcon size={18} style={{ verticalAlign: '-3px', marginRight: '6px' }} />
              {docTitle}
            </h2>
            <p>共提取 {slices.length} 个参考片段，模型回答时按双语混合检索动态注入。</p>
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
                  <span>{s.text.length} 字符</span>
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
            <div className="eyebrow">HARNESS KNOWLEDGE DISTILLATION</div>
            <h2>✦ 探索收束纪要</h2>
            <p>
              已自动整合主线回答、已合流局部修订及 {metrics?.branch_count || 0} 个多级文内分支结论（节省上下文 {metrics?.saved_percent || 0}%）。
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭收束弹窗">
            ×
          </button>
        </div>

        <div className="distill-toolbar">
          <div className="distill-tabs">
            <button type="button" className={!rawMode ? 'active' : ''} onClick={() => setRawMode(false)}>
              渲染预览
            </button>
            <button type="button" className={rawMode ? 'active' : ''} onClick={() => setRawMode(true)}>
              Markdown 源码
            </button>
          </div>
          <div className="distill-actions">
            <button type="button" className="secondary compact-btn" onClick={copyAll}>
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />} {copied ? '已复制' : '复制全文'}
            </button>
            <button type="button" className="primary compact-btn" onClick={downloadMd} data-testid="download-distill-md">
              <DownloadIcon size={13} /> 下载 .md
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
