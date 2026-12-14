import React, { useState } from 'react';
import MarkdownMessage from './MarkdownMessage';
import {
  MergeIcon,
  PinIcon,
  DownloadIcon,
  CopyIcon,
  CheckIcon,
  CloseIcon,
  FileIcon,
  UndoIcon,
  TrashIcon,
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
  include_in_main?: boolean;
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

export type CollectedQuote = {
  id: string;
  sourceConversationId: string;
  messageId: string;
  start: number;
  end: number;
  quote: string;
};

export type RevisionDetail = {
  id: string;
  branch_id?: string;
  old_quote: string;
  new_text: string;
  summary: string;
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
  allowCollectQuote,
  busy,
  onOpenCustom,
  onQuickIntent,
  onCollectQuote,
}: {
  x: number;
  y: number;
  kind: SelectionIntentKind;
  depthLabel: string;
  allowCollectQuote: boolean;
  busy: boolean;
  onOpenCustom: () => void;
  onQuickIntent: (prompt: string, intent: string, useCritic?: boolean, branchKind?: string) => void;
  onCollectQuote: () => void;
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
      style={{ left: Math.max(8, Math.min(window.innerWidth - 280, x)), top: Math.max(8, y) }}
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
      {allowCollectQuote && (
        <>
          <span className="intent-divider" aria-hidden="true" />
          <button
            type="button"
            disabled={busy}
            onPointerDown={e => e.preventDefault()}
            onClick={onCollectQuote}
            title="加入跨段引用篮，可再选其他段落一并提问"
            data-testid="intent-collect-quote-btn"
          >
            + 引用
          </button>
        </>
      )}
    </div>
  );
}

export function QuoteBasketBar({
  quotes,
  onLocateQuote,
  onRemoveQuote,
  onClearAll,
  onAskInlineMulti,
}: {
  quotes: CollectedQuote[];
  onLocateQuote: (messageId: string) => void;
  onRemoveQuote: (id: string) => void;
  onClearAll: () => void;
  onAskInlineMulti: () => void;
}) {
  if (!quotes.length) return null;
  return (
    <div className="quote-basket-bar" data-testid="quote-basket-bar">
      <div className="quote-basket-head">
        <span>已选 {quotes.length} 处跨段引用（在下方输入问题即可联合提问）</span>
        <div className="quote-basket-actions">
          <button type="button" className="quiet-action-link" onClick={onAskInlineMulti} data-testid="basket-inline-ask-btn">
            文内联合提问
          </button>
          <span className="quiet-action-dot" aria-hidden="true">·</span>
          <button type="button" className="quiet-action-link" onClick={onClearAll}>
            清空
          </button>
        </div>
      </div>
      <div className="quote-chip-list">
        {quotes.map((q, idx) => (
          <div className="quote-chip" key={q.id}>
            <button type="button" className="quote-chip-text" onClick={() => onLocateQuote(q.messageId)} title={q.quote}>
              <b>引用 {idx + 1}</b>
              <span>「{q.quote.slice(0, 32)}{q.quote.length > 32 ? '…' : ''}」</span>
            </button>
            <button type="button" className="quote-chip-remove" onClick={() => onRemoveQuote(q.id)} aria-label="移除该引用">
              ×
            </button>
          </div>
        ))}
      </div>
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
  width,
  onResize,
  onClose,
  rootTurns,
  tree,
  activeBranchId,
  activeRootUserId,
  onSelectRootTurn,
  onSelectBranchNode,
  onToggleBranchMemory,
  onDeleteBranch,
  deleteDisabled,
  onOpenDistill,
}: {
  open: boolean;
  width: number;
  onResize: (width: number) => void;
  onClose: () => void;
  rootTurns: RootTurnItem[];
  tree: TreeNodeItem[];
  activeBranchId: string | null;
  activeRootUserId: string | null;
  onSelectRootTurn: (turn: RootTurnItem) => void;
  onSelectBranchNode: (node: TreeNodeItem) => void;
  onToggleBranchMemory: (branchId: string, include: boolean) => void;
  onDeleteBranch: (branchId: string) => void;
  deleteDisabled: boolean;
  onOpenDistill: () => void;
}) {
  if (!open) return null;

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
    const isMerged = node.resolution_state === 'merged';
    const isRemembered = Boolean(node.include_in_main) || isMerged;
    const stateBadge = isMerged
      ? '已更新'
      : node.resolution_state === 'annotated'
        ? '批注'
        : node.branch_kind === 'critic'
          ? '复核'
          : node.depth > 1
            ? `第${node.depth}层`
            : '问答';
    const kids = childrenByParent.get(node.id) || [];
    const quoteClean = node.quote.replace(/\s+/g, ' ').trim();

    return (
      <div className="tree-branch-wrap" key={node.id}>
        <div className={`tree-node-card ${activeBranchId === node.id ? 'active' : ''}`} data-testid={`topology-node-${node.id}`}>
          <button
            type="button"
            className="tree-node-main-btn"
            onClick={() => onSelectBranchNode(node)}
            title={quoteClean ? `定位到原文：「${quoteClean}」` : node.first_question || node.title}
          >
            <div className="tree-node-row">
              <span className={`tree-state-pill state-${node.resolution_state}`}>{stateBadge}</span>
              <span className="tree-node-title">{node.first_question || node.title}</span>
            </div>
            {quoteClean && <div className="tree-node-quote">「{quoteClean}」</div>}
          </button>
          <button type="button" className="tree-delete-btn" disabled={deleteDisabled}
            onClick={() => onDeleteBranch(node.id)} title="删除分支" aria-label="删除分支">
            <TrashIcon size={14} aria-hidden="true" />
          </button>
          <label
            className={`tree-mem-toggle ${isRemembered ? 'on' : ''}`}
            title={isMerged ? '已更新至主对话，自动纳入后续参考' : isRemembered ? '已纳入后续主对话参考（点击取消）' : '勾选后，此分支结论将纳入后续主对话参考'}
            onClick={e => e.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={isRemembered}
              disabled={isMerged}
              onChange={e => onToggleBranchMemory(node.id, e.target.checked)}
              data-testid={`branch-memory-toggle-${node.id}`}
            />
            <span>记住</span>
          </label>
        </div>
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
          className={`tree-root-btn ${activeRootUserId === turn.userId ? 'active' : ''}`}
          onClick={() => onSelectRootTurn(turn)}
          title={turn.question}
          data-testid={`topology-root-${idx}`}
        >
          <span className="tree-root-index">{idx + 1}</span>
          <span className="tree-node-title">{turn.question}</span>
        </button>
        {l1Nodes.length > 0 && <div className="tree-children">{l1Nodes.map(renderBranchSubtree)}</div>}
      </div>
    );
  });

  const orphanNodes = tree.filter(n => n.depth === 1 && !attachedIds.has(n.id));

  return (
    <aside className="topology-sidebar" style={{ width }} data-testid="topology-tree-aside" aria-label="思考脉络">
      <div className="topology-resizer" role="separator" aria-label="调整思考脉络宽度" aria-orientation="vertical"
        aria-valuemin={240} aria-valuemax={Math.max(240, Math.min(700, window.innerWidth - 320))} aria-valuenow={width} tabIndex={0}
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); }}
        onPointerMove={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          onResize(Math.max(240, Math.min(700, window.innerWidth - 320, window.innerWidth - e.clientX)));
        }}
        onKeyDown={e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          onResize(Math.max(240, Math.min(700, window.innerWidth - 320, width + (e.key === 'ArrowLeft' ? 20 : -20))));
        }} />
      <div className="topology-sidebar-head">
        <div>
          <strong>思考脉络</strong>
        </div>
        <button type="button" className="tree-collapse-btn" onClick={onClose} title="收起侧栏" aria-label="收起思考脉络">
          ×
        </button>
      </div>

      <div className="topology-tree-scroll">
        {rootRendered}
        {orphanNodes.length > 0 && <div className="tree-children">{orphanNodes.map(renderBranchSubtree)}</div>}
        {!rootTurns.length && !tree.length && <p className="side-hint">提问后可在这里查看完整思考脉络，点击任意条目直接定位对应回答。</p>}
      </div>

      {(rootTurns.length > 0 || tree.length > 0) && (
        <div className="topology-sidebar-foot">
          <button type="button" className="tree-distill-btn" onClick={() => onOpenDistill()} data-testid="tree-distill-btn">
            <DownloadIcon size={12} /> 导出笔记 (.md)
          </button>
        </div>
      )}
    </aside>
  );
}

export function RevisionDiffModal({
  revision,
  busy,
  onUndo,
  onClose,
}: {
  revision: RevisionDetail;
  busy: boolean;
  onUndo: (id: string) => void;
  onClose: () => void;
}) {
  const oldLines = revision.old_quote.split('\n');
  const newLines = revision.new_text.split('\n');
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal diff-view-modal" onMouseDown={e => e.stopPropagation()} data-testid="revision-diff-modal">
        <div className="modal-heading">
          <div>
            <div className="eyebrow">REVISION DIFF</div>
            <h2>原文修订对比</h2>
            <p>{revision.summary}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭修订对比">
            ×
          </button>
        </div>

        <div className="diff-compare-grid">
          <div className="diff-pane old">
            <div className="diff-pane-title">修改前原片段</div>
            <pre className="diff-code-lines">
              {oldLines.map((line, i) => (
                <div key={i} className="diff-line removed">
                  <span>−</span>
                  <code>{line || ' '}</code>
                </div>
              ))}
            </pre>
          </div>
          <div className="diff-pane new">
            <div className="diff-pane-title">修订后内容</div>
            <pre className="diff-code-lines">
              {newLines.map((line, i) => (
                <div key={i} className="diff-line added">
                  <span>+</span>
                  <code>{line || ' '}</code>
                </div>
              ))}
            </pre>
          </div>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => onUndo(revision.id)}
            data-testid="diff-modal-undo-btn"
          >
            <UndoIcon size={12} style={{ verticalAlign: '-2px', marginRight: '4px' }} /> 撤销此修订
          </button>
          <button type="button" className="primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

export function SourceSliceDrawer({
  docTitle,
  slices,
  highlightLocator,
  onClose,
}: {
  docTitle: string;
  docType?: string;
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
  onClose,
}: {
  title: string;
  markdown: string;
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
