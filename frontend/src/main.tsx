import React, { useEffect, useRef, useState } from 'react';
import logo from '../images/logo.png';
import { createRoot } from 'react-dom/client';
import MarkdownMessage from './MarkdownMessage';
import ReasoningSummary from './ReasoningSummary';
import ImageAttachments from './ImageAttachments';
import {
  GearIcon,
  EditIcon,
  TrashIcon,
  DotsIcon,
  SearchIcon,
  FileIcon,
  SpinnerIcon,
  ChevronRightIcon,
  PlusIcon,
  ArrowUpIcon,
  StopIcon,
  ImagePlusIcon,
  SparklesIcon,
  PinIcon,
  MergeIcon,
  UndoIcon,
  ZapIcon,
} from './Icons';
import ToolActivity, { type ToolEvent } from './ToolActivity';
import {
  BranchResolutionBar,
  IntentSelectionToolbar,
  SessionDistillModal,
  SourceSliceDrawer,
  TopologyTreePanel,
  detectSelectionKind,
  type AncestorCrumb,
  type DocSliceItem,
  type HarnessMetrics,
  type PatchProposal,
  type SelectionIntentKind,
  type TreeNodeItem,
} from './HarnessPanels';
import './style.css';
import './enhancements.css';
import './theme.css';
import './harness.css';

type MessageImage = { id: string; filename: string; media_type: string; url?: string };
type MessageRevision = { id: string; branch_id?: string; old_quote: string; new_text: string; summary: string };
type RetrievalMeta = {
  matched?: number;
  total?: number;
  expanded_terms?: string[];
  slices?: Array<{ document_id: string; filename: string; locator: string; score: number }>;
};
type Msg = {
  images?: MessageImage[];
  revisions?: MessageRevision[];
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  status: string;
  reasoning?: string;
  reasoning_requested?: boolean | number;
  reasoning_kind?: 'content' | 'summary';
  tool_events?: string | ToolEvent[];
  model_used?: string;
  retrieval_meta?: string | RetrievalMeta;
};
type Branch = {
  id: string;
  parent_id?: string;
  depth?: number;
  source_message_id: string;
  start_offset: number;
  end_offset: number;
  quote: string;
  coordinate_type?: string;
  resolution_state?: 'open' | 'annotated' | 'merged';
  resolution_note?: string;
  branch_kind?: string;
};
type Doc = { id: string; filename: string; status: string; doc_type?: string };
type Conversation = {
  id: string;
  title: string;
  title_status?: 'pending' | 'ready';
  parent_id: string | null;
  depth?: number;
  resolution_state?: 'open' | 'annotated' | 'merged';
  resolution_note?: string;
  messages: Msg[];
  branches: Branch[];
  documents: Doc[];
  ancestors?: AncestorCrumb[];
  tree?: TreeNodeItem[];
  harness_metrics?: HarnessMetrics;
};
type Nav = { id: string; content: string; conversation_id: string; parent_id: string | null; source_message_id: string | null };
type Preset = {
  id: string;
  name: string;
  subtitle: string;
  protocol: string;
  model: string;
  fast_model: string;
  reviewer_model: string;
  base_url: string;
  requires_key: boolean;
};
type Settings = {
  protocol?: string;
  model: string;
  fast_model?: string;
  reviewer_model?: string;
  reviewer_base_url?: string;
  reviewer_api_key?: string;
  has_reviewer_key?: boolean;
  base_url: string;
  api_key: string;
  search: boolean;
  has_api_key: boolean;
  api_key_length: number;
  presets?: Preset[];
};

const ALLOWED_DOC_EXTS = [
  '.pdf', '.docx', '.md', '.markdown', '.txt', '.py', '.ts', '.tsx', '.js', '.jsx',
  '.cpp', '.c', '.h', '.java', '.go', '.rs', '.sql', '.sh', '.json', '.yaml', '.yml', '.toml', '.csv',
];

const defaults: Settings = {
  protocol: 'responses',
  model: 'gpt-4.1-mini',
  fast_model: '',
  reviewer_model: '',
  base_url: '',
  api_key: '',
  search: false,
  has_api_key: false,
  api_key_length: 0,
};

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch('/api' + path, options);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.detail || `请求失败 (${response.status})`);
  }
  return response.json();
}
const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

function parseRetrievalMeta(raw: Msg['retrieval_meta']): RetrievalMeta | null {
  if (!raw) return null;
  if (typeof raw === 'object') return raw.matched ? raw : null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.matched ? parsed : null;
  } catch {
    return null;
  }
}

function App() {
  const [list, setList] = useState<Conversation[]>([]),
    [current, setCurrent] = useState<Conversation | null>(null);
  const [branch, setBranch] = useState<Conversation | null>(null),
    [branchId, setBranchId] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false),
    [nav, setNav] = useState<Nav[]>([]),
    [navOpen, setNavOpen] = useState(false),
    [navPinned, setNavPinned] = useState(false);
  const [settings, setSettings] = useState<Settings>(defaults),
    [showSettings, setShowSettings] = useState(false);
  const [text, setText] = useState(''),
    [branchText, setBranchText] = useState(''),
    [search, setSearch] = useState(false);
  const [draftFiles, setDraftFiles] = useState<File[]>([]);
  const [images, setImages] = useState<File[]>([]),
    [branchImages, setBranchImages] = useState<File[]>([]);
  const imageInput = useRef<HTMLInputElement>(null),
    branchImageInput = useRef<HTMLInputElement>(null);
  const [reasoning, setReasoning] = useState(false);
  const [busy, setBusy] = useState<string | null>(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [selection, setSelection] = useState<{
    sourceConversationId: string;
    messageId: string;
    start: number;
    end: number;
    quote: string;
    x: number;
    y: number;
    kind: SelectionIntentKind;
    fromInline: boolean;
  } | null>(null);
  const [draft, setDraft] = useState(''),
    [asking, setAsking] = useState(false),
    [cardPos, setCardPos] = useState({ x: 0, y: 0 });
  const [jumpTarget, setJumpTarget] = useState<string | null>(null);
  const [chatMenu, setChatMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null);
  const [renaming, setRenaming] = useState(false);

  // Harness state: Patch preview, Source Slice drawer, Distill modal
  const [patchProposal, setPatchProposal] = useState<PatchProposal | null>(null);
  const [patching, setPatching] = useState(false);
  const [sliceDrawer, setSliceDrawer] = useState<{ title: string; docType: string; slices: DocSliceItem[]; highlight?: string } | null>(null);
  const [distillData, setDistillData] = useState<{ title: string; markdown: string; metrics?: HarnessMetrics } | null>(null);

  const abort = useRef<AbortController | null>(null),
    closeTimer = useRef<number | undefined>(undefined),
    fileRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<Conversation | null>(current);
  currentRef.current = current;
  const drag = useRef<{ kind: 'draft' | 'card'; dx: number; dy: number } | null>(null);

  useEffect(() => {
    setReasoning(/^(granuler-demo-|deepseek-|o[134](?:-|$)|gpt-(?:5|6)(?:[.\-]|$))/i.test(settings.model.trim()));
  }, [settings.model]);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      const { kind, dx, dy } = drag.current;
      const width = Math.min(460, window.innerWidth - 20),
        height = kind === 'card' ? 500 : 270;
      const pos = {
        x: Math.max(8, Math.min(window.innerWidth - width - 8, e.clientX - dx)),
        y: Math.max(8, Math.min(window.innerHeight - height - 8, e.clientY - dy)),
      };
      if (kind === 'card') setCardPos(pos);
      else setSelection(s => s && { ...s, ...pos });
    };
    const up = () => {
      drag.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, []);

  function startDrag(e: React.PointerEvent, kind: 'draft' | 'card') {
    if ((e.target as HTMLElement).closest('button')) return;
    const root = e.currentTarget.parentElement!.getBoundingClientRect();
    drag.current = { kind, dx: e.clientX - root.left, dy: e.clientY - root.top };
    if (kind === 'card') setPinned(true);
    e.preventDefault();
  }

  async function refreshList() {
    const items = await api<Conversation[]>('/conversations');
    setList(items);
    setCurrent(c => {
      if (!c) return c;
      const latest = items.find(item => item.id === c.id);
      return latest ? { ...c, title: latest.title, title_status: latest.title_status } : c;
    });
  }

  async function loadRoot(id: string) {
    const value = await api<Conversation>('/conversations/' + id);
    setCurrent(value);
    setNav(await api<Nav[]>('/conversations/' + id + '/navigation'));
    return value;
  }

  async function loadBranch(id: string) {
    const value = await api<Conversation>('/conversations/' + id);
    setBranch(value);
    setPatchProposal(null);
    return value;
  }

  useEffect(() => {
    (async () => {
      try {
        const s = await api<Settings>('/settings');
        setSettings({ ...s, api_key: '' });
        setSearch(s.search);
        await refreshList();
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  useEffect(() => {
    if (!list.some(c => c.title_status === 'pending')) return;
    const timer = window.setInterval(() => {
      void refreshList().catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [list]);

  useEffect(() => {
    if (!chatMenu) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('[data-chat-menu]')) setChatMenu(null);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [chatMenu]);

  useEffect(() => {
    if (!selection || asking) return;
    const changed = () => {
      const selected = window.getSelection();
      if (!selected || selected.isCollapsed) setSelection(null);
    };
    document.addEventListener('selectionchange', changed);
    return () => document.removeEventListener('selectionchange', changed);
  }, [selection, asking]);

  useEffect(() => {
    if (jumpTarget && branch) {
      requestAnimationFrame(() => {
        document.getElementById('msg-' + jumpTarget)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setJumpTarget(null);
      });
    }
  }, [branch, jumpTarget]);

  function createChat() {
    if (busy) return;
    if (current?.id === 'draft') return;
    setCurrent({ id: 'draft', title: '新对话', title_status: 'ready', parent_id: null, messages: [], branches: [], documents: [] });
    setDraftFiles([]);
    setImages([]);
    setBranchImages([]);
    setText('');
    setNav([]);
    setBranch(null);
    setBranchId(null);
    setSelection(null);
    setPatchProposal(null);
  }

  async function seedDemoShowcase() {
    if (busy) return;
    try {
      setNotice('正在准备免 Key 演示会话…');
      const res = await api<{ id: string; settings: Settings }>('/demo/seed', json('POST', {}));
      setSettings({ ...res.settings, api_key: '' });
      await refreshList();
      await loadRoot(res.id);
      setBranch(null);
      setBranchId(null);
      setNavPinned(true);
      setNotice('已加载免 Key 演示会话：试试框选回答中的公式或代码，体验多级追问、交叉挑刺与局部 Diff 合流！');
    } catch (e) {
      setError((e as Error).message);
      setNotice('');
    }
  }

  async function selectChat(id: string) {
    try {
      await loadRoot(id);
      setDraftFiles([]);
      setImages([]);
      setBranchImages([]);
      setBranch(null);
      setBranchId(null);
      setSelection(null);
      setPatchProposal(null);
    } catch (e) {
      setError(String(e));
    }
  }

  async function deleteChat(id: string) {
    if (!window.confirm('删除这个会话及其文档和所有文内问答？')) return;
    try {
      await api('/conversations/' + id, { method: 'DELETE' });
      if (current?.id === id) {
        setCurrent(null);
        setBranch(null);
        setBranchId(null);
      }
      await refreshList();
    } catch (e) {
      setError(String(e));
    }
  }

  async function saveRename() {
    if (!rename || !rename.title.trim() || renaming) return;
    setRenaming(true);
    try {
      await api('/conversations/' + rename.id, json('PATCH', { title: rename.title }));
      await refreshList();
      setRename(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRenaming(false);
    }
  }

  function hasAllowedDocExt(name: string) {
    const lower = name.toLowerCase();
    return ALLOWED_DOC_EXTS.some(ext => lower.endsWith(ext));
  }

  async function upload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !current) return;
    if (current.id === 'draft') {
      if (!hasAllowedDocExt(file.name)) setError('支持上传 PDF、Word (.docx)、Markdown (.md)、TXT 或代码文件');
      else if (file.size > 30 * 1024 * 1024) setError('文件不能超过 30 MB');
      else {
        setDraftFiles(files => [...files, file]);
        setCurrent(c =>
          c?.id === 'draft' ? { ...c, documents: [...c.documents, { id: crypto.randomUUID(), filename: file.name, status: 'staged' }] } : c
        );
      }
      e.target.value = '';
      return;
    }
    const form = new FormData();
    form.append('root_id', current.id);
    form.append('file', file);
    setNotice('正在解析文档…');
    try {
      await api('/documents', { method: 'POST', body: form });
      await loadRoot(current.id);
      setNotice('参考材料已就绪（点击左侧文件名可预览切片）');
    } catch (err) {
      setError(String(err));
      setNotice('');
    }
    e.target.value = '';
  }

  async function openDocumentSlices(docId: string, highlight?: string) {
    try {
      const data = await api<{ document: Doc; slices: DocSliceItem[] }>(`/documents/${docId}/slices`);
      setSliceDrawer({
        title: data.document.filename,
        docType: data.document.doc_type || 'pdf',
        slices: data.slices,
        highlight,
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function openDistillModal() {
    if (!current || current.id === 'draft') return;
    try {
      const data = await api<{ title: string; markdown: string; metrics: HarnessMetrics }>(`/conversations/${current.id}/distill`);
      setDistillData(data);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function addImages(files: File[], isBranch: boolean) {
    const existing = isBranch ? branchImages : images;
    if (existing.length + files.length > 4) {
      setError('每条消息最多添加 4 张图片');
      return;
    }
    if (files.some(file => !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type))) {
      setError('仅支持 PNG、JPEG、GIF 和 WebP 图片');
      return;
    }
    if (files.some(file => file.size > 4 * 1024 * 1024)) {
      setError('每张图片不能超过 4 MB');
      return;
    }
    if (isBranch) setBranchImages([...existing, ...files]);
    else setImages([...existing, ...files]);
  }

  function pasteImages(e: React.ClipboardEvent<HTMLTextAreaElement>, isBranch: boolean) {
    const files = Array.from(e.clipboardData.files).filter(file => file.type.startsWith('image/'));
    if (files.length) {
      addImages(files, isBranch);
      if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    }
  }

  async function send(
    id: string,
    content: string,
    isBranch: boolean,
    imageOverride?: File[],
    extra?: { intent?: string; useCritic?: boolean }
  ) {
    const selectedImages = imageOverride ?? (isBranch ? branchImages : images);
    if ((!content.trim() && !selectedImages.length) || busy) return;
    const isNew = !isBranch && id === 'draft';
    let liveId = id,
      accepted = !isNew;
    setBusy(id);
    setError('');
    const controller = new AbortController();
    abort.current = controller;
    if (isBranch) {
      setBranchText('');
      setBranchImages([]);
    } else {
      setText('');
      setImages([]);
    }
    const imageUrls = selectedImages.map(file => URL.createObjectURL(file));
    let sent = false;
    const user: Msg = {
      id: 'temp-user',
      conversation_id: id,
      role: 'user',
      content: content.trim(),
      status: 'complete',
      images: selectedImages.map((file, index) => ({
        id: 'temporary-' + index,
        filename: file.name,
        media_type: file.type,
        url: imageUrls[index],
      })),
    };
    const useReasoning = isBranch ? false : reasoning;
    const assistant: Msg = { id: 'temp-assistant', conversation_id: id, role: 'assistant', content: '', status: 'generating', reasoning_requested: useReasoning };
    const update = (fn: (c: Conversation) => Conversation) =>
      isBranch ? setBranch(c => (c && c.id === id ? fn(c) : c)) : setCurrent(c => (c && (c.id === id || c.id === liveId) ? fn(c) : c));
    update(c => ({
      ...c,
      title_status: !isBranch && c.title === '新对话' && !c.messages.some(m => m.role === 'user') ? 'pending' : c.title_status,
      messages: [...c.messages, user, assistant],
    }));
    try {
      let request: RequestInit;
      if (isNew || selectedImages.length) {
        const form = new FormData();
        form.append('content', content);
        form.append('search', String(search));
        form.append('reasoning', String(useReasoning));
        if (extra?.intent) form.append('intent', extra.intent);
        if (extra?.useCritic) form.append('use_critic', String(extra.useCritic));
        if (isNew) for (const file of draftFiles) form.append('files', file);
        for (const file of selectedImages) form.append('images', file);
        request = { method: 'POST', body: form, signal: controller.signal };
      } else {
        request = {
          ...json('POST', {
            content,
            search,
            reasoning: useReasoning,
            intent: extra?.intent || '',
            use_critic: Boolean(extra?.useCritic),
          }),
          signal: controller.signal,
        };
      }
      const response = await fetch(
        isNew ? '/api/conversations/start' : '/api/conversations/' + id + (selectedImages.length ? '/messages-with-images' : '/messages'),
        request
      );
      if (!response.ok) {
        const d = await response.json();
        throw new Error(d.detail || '请求失败');
      }
      sent = true;
      const reader = response.body!.getReader(),
        decoder = new TextDecoder();
      let buffer = '',
        assistantId = 'temp-assistant';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() || '';
        for (const event of events) {
          const line = event.split('\n').find(x => x.startsWith('data: '));
          if (!line) continue;
          const data = JSON.parse(line.slice(6));
          if (data.type === 'start') {
            if (isNew) {
              liveId = data.conversation_id;
              accepted = true;
              setDraftFiles([]);
            }
            assistantId = data.assistant_id;
            update(c => ({
              ...c,
              id: isNew ? liveId : c.id,
              documents: isNew ? c.documents.map(d => ({ ...d, status: 'ready' })) : c.documents,
              messages: c.messages.map(m =>
                m.id === 'temp-assistant'
                  ? { ...m, id: data.assistant_id, conversation_id: liveId, model_used: data.model_used || '' }
                  : m.id === 'temp-user'
                    ? { ...m, id: data.user_id, conversation_id: liveId }
                    : m
              ),
            }));
            if (!isBranch) void refreshList().catch(() => {});
          }
          if (data.type === 'retrieval') {
            update(c => ({
              ...c,
              messages: c.messages.map(m => (m.id === assistantId ? { ...m, retrieval_meta: data.meta } : m)),
            }));
          }
          if (data.type === 'delta')
            update(c => ({ ...c, messages: c.messages.map(m => (m.id === assistantId ? { ...m, content: m.content + data.text } : m)) }));
          if (data.type === 'reasoning')
            update(c => ({
              ...c,
              messages: c.messages.map(m => (m.id === assistantId ? { ...m, reasoning: (m.reasoning || '') + data.text, reasoning_kind: data.kind } : m)),
            }));
          if (data.type === 'error') setError(data.message);
          if (data.type === 'notice') setNotice(data.message);
          if (data.type === 'tool_event')
            update(c => ({
              ...c,
              messages: c.messages.map(m => {
                if (m.id !== assistantId) return m;
                const events = parseToolEvents(m.tool_events);
                return { ...m, tool_events: [...events.filter(e => e.id !== data.event.id), data.event] };
              }),
            }));
        }
      }
    } catch (e) {
      if (!sent) {
        if (isBranch) {
          setBranchText(content);
          setBranchImages(selectedImages);
        } else {
          setText(content);
          setImages(selectedImages);
        }
        update(c => ({ ...c, title_status: isNew ? 'ready' : c.title_status, messages: c.messages.filter(m => m.id !== 'temp-user' && m.id !== 'temp-assistant') }));
      }
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      setBusy(null);
      abort.current = null;
      try {
        const rootId = isBranch ? current?.id : liveId;
        if (accepted && rootId && rootId !== 'draft' && (currentRef.current?.id === rootId || currentRef.current?.id === id)) await loadRoot(rootId);
        if (isBranch) await loadBranch(id);
        await refreshList();
      } catch (e) {
        setError(String(e));
      } finally {
        imageUrls.forEach(url => URL.revokeObjectURL(url));
      }
    }
  }

  function captureSelection(message: Msg, container: HTMLElement, fromInline = false) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || message.status !== 'complete') return;
    const range = sel.getRangeAt(0);
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
    const before = range.cloneRange();
    before.selectNodeContents(container);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length,
      quote = range.toString(),
      rect = range.getBoundingClientRect();
    if (!quote.trim()) return;

    const startEl = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;
    const inCodeEl = Boolean(startEl?.closest('pre, code'));
    const inMathEl = Boolean(startEl?.closest('.katex'));
    const kind = detectSelectionKind(quote, inCodeEl, inMathEl);

    setSelection({
      sourceConversationId: message.conversation_id,
      messageId: message.id,
      start,
      end: start + quote.length,
      quote,
      x: Math.max(8, Math.min(window.innerWidth - 360, rect.left)),
      y: Math.max(8, rect.top - 46),
      kind,
      fromInline,
    });
    setAsking(false);
  }

  async function launchBranchWithQuestion(questionText: string, opts?: { intent?: string; useCritic?: boolean; branchKind?: string }) {
    if (!current || !selection || !questionText.trim()) return;
    const selSnap = selection;
    try {
      const result = await api<{ id: string; depth?: number }>(
        '/conversations/' + selSnap.sourceConversationId + '/branches',
        json('POST', {
          source_message_id: selSnap.messageId,
          start_offset: selSnap.start,
          end_offset: selSnap.end,
          quote: selSnap.quote,
          coordinate_type: 'rendered',
          branch_kind: opts?.branchKind || 'ask',
        })
      );
      if (!selSnap.fromInline) {
        setCardPos({
          x: Math.min(window.innerWidth - 470, Math.max(10, selSnap.x)),
          y: Math.min(window.innerHeight - 520, Math.max(12, selSnap.y + 42)),
        });
      }
      setBranchImages([]);
      setBranchText('');
      setBranchId(result.id);
      setPinned(true);
      await loadRoot(current.id);
      await loadBranch(result.id);
      setDraft('');
      setSelection(null);
      setAsking(false);
      window.getSelection()?.removeAllRanges();
      await send(result.id, questionText, true, [], { intent: opts?.intent, useCritic: opts?.useCritic });
    } catch (e) {
      setError(String(e));
    }
  }

  async function createBranch() {
    await launchBranchWithQuestion(draft);
  }

  function rightSafeBound() {
    return (navPinned || navOpen) && window.innerWidth >= 1020 ? 336 : 16;
  }

  async function openBranch(id: string, el?: HTMLElement | null, pin = false) {
    window.clearTimeout(closeTimer.current);
    if (id !== branchId) {
      setBranchImages([]);
      setBranchText('');
      setPatchProposal(null);
    }
    const maxLeft = Math.max(20, window.innerWidth - rightSafeBound() - 465);
    if (el) {
      const r = el.getBoundingClientRect();
      setCardPos({
        x: Math.max(16, Math.min(maxLeft, r.right + 10)),
        y: Math.max(16, Math.min(window.innerHeight - 520, r.top)),
      });
    } else if (!cardPos.x && !cardPos.y) {
      setCardPos({ x: maxLeft, y: 88 });
    } else {
      setCardPos(pos => ({ x: Math.min(pos.x, maxLeft), y: pos.y }));
    }
    setBranchId(id);
    setPinned(pin);
    try {
      await loadBranch(id);
    } catch (e) {
      setError(String(e));
    }
  }

  function leaveCard() {
    if (!pinned)
      closeTimer.current = window.setTimeout(() => {
        setBranchId(null);
        setBranch(null);
      }, 300);
  }

  async function jumpToTreeNode(node: TreeNodeItem) {
    const marker = document.querySelector(`[data-branches~="${node.id}"]`) as HTMLElement | null;
    const target = marker || document.getElementById('msg-' + node.source_message_id);
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await openBranch(node.id, target, true);
  }

  async function foldBranchAnnotation() {
    if (!branchId || !current || patching) return;
    setPatching(true);
    try {
      await api(`/branches/${branchId}/annotate`, json('POST', { note: '' }));
      await loadRoot(current.id);
      await loadBranch(branchId);
      setNotice('已浓缩为行内小批注（零主线上下文污染）');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPatching(false);
    }
  }

  async function requestPatchProposal() {
    if (!branchId || patching) return;
    setPatching(true);
    try {
      const proposal = await api<PatchProposal>(`/branches/${branchId}/propose-patch`, json('POST', {}));
      setPatchProposal(proposal);
      setPinned(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPatching(false);
    }
  }

  async function confirmApplyPatch(proposedText: string, summary: string) {
    if (!branchId || !current || patching) return;
    setPatching(true);
    try {
      await api(`/branches/${branchId}/apply-patch`, json('POST', { proposed_text: proposedText, summary }));
      setPatchProposal(null);
      await loadRoot(current.id);
      await loadBranch(branchId);
      setNotice('已将局部修订合流替换至上级回答，并记录精简摘要（随时可一键撤销）');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPatching(false);
    }
  }

  async function undoMessageRevision(revisionId: string) {
    if (!current || patching) return;
    setPatching(true);
    try {
      await api(`/revisions/${revisionId}/undo`, json('POST', {}));
      await loadRoot(current.id);
      if (branchId) await loadBranch(branchId);
      setNotice('已撤销该项局部合流修订，恢复原回答内容');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPatching(false);
    }
  }

  const messageView = (m: Msg, inline = false) => {
    const c = inline ? branch : current;
    const index = c?.messages.findIndex(item => item.id === m.id) ?? -1;
    const previous = index > 0 ? c?.messages[index - 1] : undefined;
    // Both root messages and branch messages support child branch highlights!
    const anchors = ((inline ? branch?.branches : current?.branches) || []).filter(a => a.source_message_id === m.id);
    const annotatedBranches = anchors.filter(a => a.resolution_state === 'annotated' && a.resolution_note);
    const events = parseToolEvents(m.tool_events);
    const thinkingEvents = events.filter(e => e.area === 'reasoning');
    const bodyEvents = events.filter(e => e.area === 'body');
    const retrieval = parseRetrievalMeta(m.retrieval_meta);

    return (
      <div className={'message ' + m.role} id={'msg-' + m.id} key={m.id}>
        <div className="avatar">{m.role === 'user' ? '你' : <img src={logo} alt="" />}</div>
        <div className="message-body">
          <div className="message-label">
            {m.role === 'user' ? '你' : 'Granuler'}
            {m.role === 'assistant' && m.model_used && <span className="msg-model-badge">{m.model_used}</span>}
            {m.status === 'generating' && <span className="muted"> 正在生成…</span>}
          </div>

          {m.reasoning || thinkingEvents.length ? (
            <ReasoningSummary text={m.reasoning || ''} kind={m.reasoning_kind} events={thinkingEvents} />
          ) : (
            !!m.reasoning_requested && (
              <div className="reasoning-box">{m.status === 'generating' ? '✧ 正在等待思考内容…' : '✧ 模型未返回可显示的思考内容'}</div>
            )
          )}

          {retrieval && retrieval.slices && retrieval.slices.length > 0 && (
            <div
              className="retrieval-trace-chip"
              title="点击查看命中的原文切片"
              onClick={() => openDocumentSlices(retrieval.slices![0].document_id, retrieval.slices![0].locator)}
              data-testid="retrieval-trace-chip"
            >
              <span>🔍 混合检索命中 {retrieval.matched} 段参考切片</span>
              {retrieval.expanded_terms && retrieval.expanded_terms.length > 0 && (
                <span>
                  · 双语扩展：
                  {retrieval.expanded_terms.slice(0, 4).map(t => (
                    <code key={t} className="retrieval-term">
                      {t}
                    </code>
                  ))}
                </span>
              )}
            </div>
          )}

          <ToolActivity events={bodyEvents} />

          {!!m.images?.length && (
            <div className="message-images">
              {m.images.map(image => (
                <img key={image.id} src={image.url || `/api/messages/${m.id}/images/${image.id}`} alt={image.filename} loading="lazy" />
              ))}
            </div>
          )}

          <div
            className={'message-text ' + (m.role === 'assistant' ? 'markdown' : '')}
            onMouseUp={e => {
              if (m.role === 'assistant') captureSelection(m, e.currentTarget, inline);
            }}
            onMouseOver={e => {
              const marker = (e.target as HTMLElement).closest('mark[data-branch]') as HTMLElement | null;
              if (marker && !inline && !pinned && marker.dataset.branch !== branchId) void openBranch(marker.dataset.branch!, marker);
            }}
            onMouseOut={e => {
              const marker = (e.target as HTMLElement).closest('mark[data-branch]');
              if (marker && !inline && !marker.contains(e.relatedTarget as Node | null)) leaveCard();
            }}
            onClick={e => {
              const marker = (e.target as HTMLElement).closest('mark[data-branch]') as HTMLElement | null;
              if (marker) {
                const ids = (marker.dataset.branches || marker.dataset.branch || '').split(' ');
                const next = ids[(ids.indexOf(branchId || '') + 1) % ids.length];
                void openBranch(next, inline ? undefined : marker, true);
              }
            }}
          >
            {m.role === 'assistant' ? <MarkdownMessage content={m.content} anchors={anchors} /> : m.content}
          </div>

          {(annotatedBranches.length > 0 || (m.revisions && m.revisions.length > 0)) && (
            <div className="message-harness-footnotes">
              {annotatedBranches.map(a => (
                <button
                  type="button"
                  key={a.id}
                  className="inline-annotation-strip"
                  onClick={() => openBranch(a.id, undefined, true)}
                  data-testid={`inline-annotation-${a.id}`}
                >
                  <PinIcon size={12} />
                  <span>
                    <strong>行内批注</strong>（针对「{a.quote.slice(0, 22)}{a.quote.length > 22 ? '…' : ''}」）：{a.resolution_note}
                  </span>
                </button>
              ))}
              {m.revisions?.map(rev => (
                <div key={rev.id} className="inline-revision-strip" data-testid={`inline-revision-${rev.id}`}>
                  <span>
                    <MergeIcon size={12} />
                    <strong>已合流局部修订：</strong>
                    {rev.summary}
                  </span>
                  <button type="button" className="undo-rev-btn" onClick={() => undoMessageRevision(rev.id)} data-testid={`undo-revision-${rev.id}`}>
                    <UndoIcon size={11} /> 撤销修订
                  </button>
                </div>
              ))}
            </div>
          )}

          {m.status === 'error' && (
            <div className="failure">
              生成失败。{' '}
              {previous?.role === 'user' && (
                <button className="link-button" disabled={!!busy} onClick={() => send(m.conversation_id, previous.content, inline)}>
                  重新提问
                </button>
              )}
            </div>
          )}
          {m.status === 'interrupted' && <div className="muted">生成已停止</div>}
        </div>
      </div>
    );
  };

  const currentBranchDepth = branch?.depth || 1;
  const activeQuote =
    branch?.ancestors && branch.ancestors.length > 0
      ? branch.ancestors[branch.ancestors.length - 1].quote
      : current?.branches.find(a => a.id === branchId)?.quote || '';
  const isDemoProtocol = settings.protocol === 'demo';
  const metrics = current?.harness_metrics;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon">
            <img src={logo} alt="Granuler 标志" />
          </span>
          <div>
            Granuler
            <small>BRANCHING HARNESS</small>
          </div>
        </div>
        <button className="new-chat" onClick={createChat}>
          <PlusIcon size={17} aria-hidden="true" /> 新建对话
        </button>
        <button type="button" className="demo-seed-btn" onClick={seedDemoShowcase} data-testid="sidebar-seed-demo">
          <ZapIcon size={14} /> 加载免 Key 演示会话
        </button>

        <div className="section-label">
          你的对话 <span>{list.length}</span>
        </div>
        <div className="chat-list">
          {list.map(c => (
            <div className={'chat-item ' + (current?.id === c.id ? 'selected' : '')} key={c.id}>
              <button onClick={() => selectChat(c.id)} title={c.title_status === 'pending' ? '正在生成标题' : c.title}>
                <FileIcon size={15} aria-hidden="true" />
                <span>{c.title_status === 'pending' ? <TitleLoading /> : c.title}</span>
              </button>
              <button
                className="chat-menu-trigger"
                data-chat-menu
                aria-label="会话操作"
                title="会话操作"
                onClick={e => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setChatMenu(chatMenu?.id === c.id ? null : { id: c.id, x: r.right + 8, y: Math.max(8, Math.min(window.innerHeight - 110, r.top)) });
                }}
              >
                <DotsIcon size={18} aria-hidden="true" />
              </button>
            </div>
          ))}
          {!list.length && <div className="side-hint">你的非线性思考记录会出现在这里</div>}
        </div>

        {current && (
          <div className="documents">
            <div className="section-label">
              多源参考材料{' '}
              <button onClick={() => fileRef.current?.click()} title="上传 PDF / 代码 / Markdown / Word">
                ＋
              </button>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,.docx,.md,.markdown,.txt,.py,.ts,.tsx,.js,.jsx,.cpp,.c,.h,.java,.go,.rs,.sql,.sh,.json,.yaml,.yml,.toml,.csv,application/pdf"
              hidden
              onChange={upload}
            />
            {current.documents.map(d => {
              const ext = d.filename.includes('.') ? d.filename.split('.').pop() : 'doc';
              return (
                <div
                  className={`doc ${d.status === 'ready' ? 'doc-clickable' : ''}`}
                  key={d.id}
                  onClick={() => d.status === 'ready' && openDocumentSlices(d.id)}
                  title={d.status === 'ready' ? `${d.filename}（点击预览切片）` : d.filename}
                  data-testid={`doc-item-${d.filename}`}
                >
                  <FileIcon size={15} aria-hidden="true" />
                  <span>{d.filename}</span>
                  <em className="doc-ext-badge">{ext}</em>
                  <i>{d.status === 'staged' ? '待发送' : '已就绪'}</i>
                </div>
              );
            })}
            {!current.documents.length && (
              <button className="upload" onClick={() => fileRef.current?.click()}>
                ＋ 上传 PDF / 代码 / MD / Word
              </button>
            )}
          </div>
        )}

        <button className="settings-button" onClick={() => setShowSettings(true)}>
          <GearIcon size={18} aria-hidden="true" /> <span>设置与模型路由</span>
          <ChevronRightIcon size={16} aria-hidden="true" />
        </button>
        <div className="local-label">● 本地工作空间 · {isDemoProtocol ? '免 Key 演示模式' : '真实模型连接'}</div>
      </aside>

      <main className="main">
        <header>
          <div>
            <strong>{current?.title_status === 'pending' ? <TitleLoading /> : current?.title || '你的阅读与思考工作台'}</strong>
            {!current && <small>带分支上下文编排（Harness）的通用大模型工作台</small>}
          </div>
          <div className="header-actions">
            {metrics && metrics.branch_count > 0 && (
              <span className="header-harness-pill" title="支线问答已与主线隔离，避免长对话上下文污染">
                ✦ 已省 {metrics.saved_percent}% 主线上下文
              </span>
            )}
            {current && current.id !== 'draft' && current.messages.length > 0 && (
              <button type="button" className="header-distill-btn" onClick={openDistillModal} data-testid="header-distill-btn">
                <SparklesIcon size={14} /> 收束纪要
              </button>
            )}
            <span
              className={`model-pill clickable-pill ${isDemoProtocol ? 'demo-pill' : ''}`}
              onClick={() => setShowSettings(true)}
              title="点击切换服务商、异构路由或演示模式"
            >
              ✦ {isDemoProtocol ? `本地演示 (${settings.model})` : settings.model}
              {settings.fast_model && settings.fast_model !== settings.model ? ` · 快问:${settings.fast_model}` : ''}
            </span>
          </div>
        </header>

        {error && (
          <div className="alert" role="alert">
            {error}
            <button onClick={() => setError('')}>×</button>
          </div>
        )}
        {notice && (
          <div className="notice" onClick={() => setNotice('')}>
            {notice} ×
          </div>
        )}

        {!current ? (
          <div className="welcome">
            <div className="welcome-icon">
              <img src={logo} alt="" />
            </div>
            <div className="eyebrow">NON-LINEAR THINKING HARNESS</div>
            <h1>让每个追问，都有自己的分支与归宿。</h1>
            <p>
              长回复里只卡在一小段？框选代码、公式或观点原地展开多级对话，支持异构模型挑刺、折叠行内批注与局部红绿 Diff 合流改写主文，告别线性滚屏与上下文污染。
            </p>
            <div className="welcome-actions-row">
              <button className="primary" onClick={createChat}>
                开始一段新对话 <span>→</span>
              </button>
              <button type="button" className="welcome-demo-btn" onClick={seedDemoShowcase} data-testid="welcome-seed-demo">
                <ZapIcon size={15} /> 免 Key 体验完整示例会话
              </button>
            </div>
            <div className="steps">
              <div>
                <b>01</b>
                <strong>多厂商 / 零配置</strong>
                <small>兼容 DeepSeek / OpenAI / 通义 / Ollama 及本地演示</small>
              </div>
              <div>
                <b>02</b>
                <strong>多级面包屑深挖</strong>
                <small>单卡三级追问 + 意图胶囊 + 换模型交叉挑刺</small>
              </div>
              <div>
                <b>03</b>
                <strong>折叠批注 & 局部合流</strong>
                <small>红绿 Diff 原地修订主回答，一键导出收束纪要</small>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="scroll-area">
              <div className="conversation">
                {!current.messages.length && (
                  <div className="empty-chat">
                    <div className="empty-icon">✦</div>
                    <h2>今天想深入推敲什么问题？</h2>
                    <p>可关联左侧 PDF、代码文件（.py/.ts）、Markdown 或 Word，也可直接提问。</p>
                    <div className="hint-card">小提示：框选回答中的公式、代码块或任意句子，会自动识别意图并开启不污染主线的多级分支。</div>
                  </div>
                )}
                {current.messages.map(m => messageView(m))}
              </div>
            </div>
            <div className="composer-wrap">
              <div className="composer">
                <ImageAttachments files={images} remove={index => setImages(images.filter((_, i) => i !== index))} />
                <textarea
                  onPaste={e => pasteImages(e, false)}
                  placeholder="提出你的主线问题（细枝末节可在回复生成后直接框选原位追问）…"
                  value={text}
                  onChange={e => setText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void send(current.id, text, false);
                    }
                  }}
                />
                <div className="composer-bottom">
                  <input
                    ref={imageInput}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    multiple
                    hidden
                    onChange={e => {
                      addImages(Array.from(e.target.files || []), false);
                      e.target.value = '';
                    }}
                  />
                  <button type="button" className="image-add" title="添加图片" aria-label="添加图片" onClick={() => imageInput.current?.click()}>
                    <ImagePlusIcon size={18} />
                  </button>
                  <button className={'search-toggle ' + (search ? 'on' : '')} onClick={() => setSearch(!search)}>
                    <SearchIcon size={14} aria-hidden="true" /> 联网搜索 {search ? '已开启' : ''}
                  </button>
                  <button
                    className={'search-toggle ' + (reasoning ? 'on' : '')}
                    onClick={() => setReasoning(!reasoning)}
                    title="开启时请求主线模型的深度思考过程或摘要"
                  >
                    ✧ 深度思考 {reasoning ? '已开启' : ''}
                  </button>
                  <span>Enter 发送 · Shift + Enter 换行</span>
                  {busy ? (
                    <button className="send" onClick={() => abort.current?.abort()} title="停止生成">
                      <StopIcon size={13} fill="currentColor" aria-hidden="true" />
                    </button>
                  ) : (
                    <button className="send" disabled={!text.trim() && !images.length} onClick={() => send(current.id, text, false)} title="发送">
                      <ArrowUpIcon size={18} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
              <div className="disclaimer">
                {isDemoProtocol
                  ? '当前处于本地免 Key 演示 Harness 模式；在左下角「设置」填入 API Key 或连本机 Ollama 即可切换真实模型。'
                  : 'AI 生成的内容可能存在错误，可框选可疑句子点击「换模型挑刺」核验。'}
              </div>
            </div>
          </>
        )}
      </main>

      {current && (
        <TopologyTreePanel
          open={navOpen}
          pinnedOpen={navPinned}
          onToggleOpen={() => {
            setNavPinned(p => !p);
            setNavOpen(o => !o);
          }}
          onHoverChange={inside => {
            if (!navPinned) setNavOpen(inside);
          }}
          navCount={nav.length}
          tree={current.tree || []}
          metrics={current.harness_metrics}
          activeBranchId={branchId}
          onSelectBranchNode={jumpToTreeNode}
          onOpenDistill={openDistillModal}
        />
      )}

      {selection &&
        (!asking ? (
          <IntentSelectionToolbar
            x={selection.x}
            y={selection.y}
            kind={selection.kind}
            depthLabel={selection.fromInline ? `↳ 开 L${currentBranchDepth + 1} 深挖` : '✦ 文内提问'}
            busy={!!busy}
            onOpenCustom={() => {
              setAsking(true);
              if (!selection.fromInline) {
                setSelection({
                  ...selection,
                  x: Math.max(8, Math.min(window.innerWidth - rightSafeBound() - 420, selection.x)),
                  y: Math.max(8, Math.min(window.innerHeight - 290, selection.y)),
                });
              }
            }}
            onQuickIntent={(prompt, intent, useCritic, branchKind) => {
              void launchBranchWithQuestion(prompt, { intent, useCritic, branchKind });
            }}
          />
        ) : !selection.fromInline ? (
          <div className="branch-card draft-card" style={{ left: selection.x, top: selection.y }} data-testid="branch-draft-card">
            <div className="branch-head drag-handle" onPointerDown={e => startDrag(e, 'draft')}>
              <div>
                <span>✦</span>
                <strong>文内提问</strong>
                <small>拖动标题栏可移动</small>
              </div>
              <button onClick={() => setSelection(null)} aria-label="关闭">
                ×
              </button>
            </div>
            <div className="branch-quote">{selection.quote}</div>
            <div className="draft-body">
              <p>你想针对这段内容追问什么？（提问与主线上下文隔离）</p>
              <textarea
                autoFocus
                value={draft}
                onChange={e => setDraft(e.target.value)}
                placeholder="输入你的问题…"
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void createBranch();
                  }
                }}
              />
            </div>
            <div className="draft-actions">
              <span>Enter 发送 · Shift + Enter 换行</span>
              <button className="primary" disabled={!draft.trim() || !!busy} onClick={createBranch}>
                开始提问 →
              </button>
            </div>
          </div>
        ) : null)}

      {branchId && branch && (
        <div
          className="branch-card harness-branch-card"
          style={{ left: cardPos.x, top: cardPos.y }}
          onMouseEnter={() => window.clearTimeout(closeTimer.current)}
          onMouseLeave={leaveCard}
          data-testid="active-branch-card"
        >
          <div className="branch-head drag-handle" onPointerDown={e => startDrag(e, 'card')}>
            <div>
              <span>✦</span>
              <strong>L{currentBranchDepth} 文内对话</strong>
              <small>{pinned ? '已固定' : '悬浮预览'} · 拖动可移位</small>
            </div>
            <button
              onClick={() => {
                setBranch(null);
                setBranchId(null);
                setPinned(false);
                setPatchProposal(null);
              }}
              aria-label="关闭文内对话"
            >
              ×
            </button>
          </div>

          {branch.ancestors && branch.ancestors.length > 1 && (
            <div className="branch-breadcrumbs" role="navigation" aria-label="多级对话面包屑" data-testid="branch-breadcrumbs">
              {branch.ancestors.map((crumb, idx) => {
                const isLast = idx === branch.ancestors!.length - 1;
                const isRoot = !crumb.parent_id;
                return (
                  <React.Fragment key={crumb.id}>
                    {idx > 0 && <span className="crumb-sep">▸</span>}
                    <button
                      type="button"
                      className={`crumb-btn ${isLast ? 'current' : ''}`}
                      onClick={() => {
                        if (isRoot) {
                          setBranch(null);
                          setBranchId(null);
                          setPinned(false);
                        } else if (!isLast) {
                          void openBranch(crumb.id, undefined, true);
                        }
                      }}
                      title={crumb.quote || crumb.label}
                    >
                      {isRoot ? '主线' : `L${crumb.depth}: ${crumb.label}`}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          <div className="branch-quote">{activeQuote}</div>
          <div className="branch-sub-hint">提示：在下方回复中继续框选任意词句，可在同一张卡内进入 L{currentBranchDepth + 1} 深挖</div>

          <div className="branch-messages">{branch.messages.map(m => messageView(m, true))}</div>

          {selection && asking && selection.fromInline && (
            <div className="inline-nested-draft" data-testid="inline-nested-draft">
              <div className="inline-nested-head">
                <span>↳ 开启 L{currentBranchDepth + 1} 深挖：「{selection.quote.slice(0, 34)}{selection.quote.length > 34 ? '…' : ''}」</span>
                <button type="button" onClick={() => { setSelection(null); setAsking(false); }} aria-label="取消子级深挖">×</button>
              </div>
              <div className="inline-nested-row">
                <input
                  autoFocus
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  placeholder={`输入 L${currentBranchDepth + 1} 追问内容，回车即在本卡推进…`}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void createBranch();
                    }
                  }}
                />
                <button type="button" className="primary compact-btn" disabled={!draft.trim() || !!busy} onClick={createBranch}>
                  进入 L{currentBranchDepth + 1} →
                </button>
              </div>
            </div>
          )}

          <BranchResolutionBar
            resolutionState={branch.resolution_state}
            resolutionNote={branch.resolution_note}
            hasCompletedReply={branch.messages.some(m => m.role === 'assistant' && m.status === 'complete')}
            busy={!!busy || patching}
            patchProposal={patchProposal}
            onFoldAnnotate={foldBranchAnnotation}
            onProposePatch={requestPatchProposal}
            onApplyPatch={confirmApplyPatch}
            onCancelPatch={() => setPatchProposal(null)}
          />

          <div className="branch-attachments">
            <ImageAttachments files={branchImages} remove={index => setBranchImages(branchImages.filter((_, i) => i !== index))} />
          </div>
          <div className="branch-input">
            <input
              ref={branchImageInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              hidden
              onChange={e => {
                addImages(Array.from(e.target.files || []), true);
                e.target.value = '';
              }}
            />
            <button type="button" className="image-add" title="添加图片" aria-label="添加图片" onClick={() => branchImageInput.current?.click()}>
              <ImagePlusIcon size={17} />
            </button>
            <textarea
              onPaste={e => pasteImages(e, true)}
              placeholder={`在 L${currentBranchDepth} 分支继续追问…`}
              value={branchText}
              onFocus={() => setPinned(true)}
              onChange={e => setBranchText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send(branchId, branchText, true);
                }
              }}
            />
            <button disabled={(!branchText.trim() && !branchImages.length) || !!busy} onClick={() => send(branchId, branchText, true)} aria-label="发送">
              <ArrowUpIcon size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {chatMenu && (
        <div className="chat-menu" data-chat-menu style={{ left: chatMenu.x, top: chatMenu.y }}>
          <button
            onClick={() => {
              const item = list.find(c => c.id === chatMenu.id);
              if (item) setRename({ id: item.id, title: item.title_status === 'pending' ? '' : item.title });
              setChatMenu(null);
            }}
          >
            <EditIcon size={15} strokeWidth={1.7} aria-hidden="true" />
            重命名
          </button>
          <button
            className="destructive"
            onClick={() => {
              const id = chatMenu.id;
              setChatMenu(null);
              void deleteChat(id);
            }}
          >
            <TrashIcon size={15} strokeWidth={1.7} aria-hidden="true" />
            删除
          </button>
        </div>
      )}

      {rename && (
        <div className="modal-backdrop" onMouseDown={() => setRename(null)}>
          <form
            className="rename-dialog"
            onMouseDown={e => e.stopPropagation()}
            onSubmit={e => {
              e.preventDefault();
              void saveRename();
            }}
          >
            <h2>重命名会话</h2>
            <input autoFocus maxLength={80} value={rename.title} onChange={e => setRename({ ...rename, title: e.target.value })} aria-label="会话名称" />
            <div className="modal-actions">
              <button type="button" className="secondary" onClick={() => setRename(null)}>
                取消
              </button>
              <button className="primary" disabled={renaming || !rename.title.trim()}>
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      {showSettings && (
        <SettingsDialog
          settings={settings}
          close={() => setShowSettings(false)}
          saved={s => {
            setSettings(s);
            setSearch(s.search);
          }}
        />
      )}

      {sliceDrawer && (
        <SourceSliceDrawer
          docTitle={sliceDrawer.title}
          docType={sliceDrawer.docType}
          slices={sliceDrawer.slices}
          highlightLocator={sliceDrawer.highlight}
          onClose={() => setSliceDrawer(null)}
        />
      )}

      {distillData && (
        <SessionDistillModal
          title={distillData.title}
          markdown={distillData.markdown}
          metrics={distillData.metrics}
          onClose={() => setDistillData(null)}
        />
      )}
    </div>
  );
}

function TitleLoading() {
  return (
    <span className="title-loading" role="status" aria-label="正在生成标题">
      <SpinnerIcon className="title-spinner" size={15} aria-hidden="true" />
    </span>
  );
}

function parseToolEvents(value: Msg['tool_events']): ToolEvent[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function SettingsDialog({ settings, close, saved }: { settings: Settings; close: () => void; saved: (s: Settings) => void }) {
  const [form, setForm] = useState<Settings>({
    protocol: settings.protocol || 'responses',
    fast_model: settings.fast_model || '',
    reviewer_model: settings.reviewer_model || '',
    ...settings,
    api_key: '',
  });
  const [status, setStatus] = useState(''),
    [working, setWorking] = useState(false);

  async function action(kind: 'save' | 'test' | 'delete') {
    setWorking(true);
    setStatus('');
    try {
      if (kind === 'test') {
        await api('/settings/test', json('POST', form));
        setStatus(form.protocol === 'demo' ? '本地演示 Harness 就绪，无需 API Key 即可体验全部功能。' : '连接成功，模型可以使用。');
      } else if (kind === 'delete') {
        const s = await api<Settings>('/settings/api-key', { method: 'DELETE' });
        setForm({ ...form, api_key: '', has_api_key: false, api_key_length: 0 });
        saved({ ...s, api_key: '' });
        setStatus('API Key 已删除。');
      } else {
        const s = await api<Settings>('/settings', json('PUT', form));
        saved({ ...s, api_key: '' });
        setForm({ ...s, api_key: '' });
        setStatus('设置已保存。');
      }
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  const presets: Preset[] = form.presets || [
    { id: 'deepseek', name: 'DeepSeek', subtitle: '推荐 deepseek-flash', protocol: 'responses', model: 'deepseek-flash', fast_model: 'deepseek-flash', reviewer_model: 'deepseek-flash', base_url: 'https://api.deepseek.com', requires_key: true },
    { id: 'openai', name: 'OpenAI', subtitle: '使用官方默认地址', protocol: 'responses', model: 'gpt-4.1-mini', fast_model: 'gpt-4.1-mini', reviewer_model: 'gpt-4.1', base_url: '', requires_key: true },
    { id: 'compatible', name: '通义 / 硅基 / Kimi', subtitle: '标准 Chat Completions (/v1)', protocol: 'chat_completions', model: 'Qwen/Qwen2.5-72B-Instruct', fast_model: 'Qwen/Qwen2.5-7B-Instruct', reviewer_model: 'Qwen/Qwen2.5-72B-Instruct', base_url: 'https://api.siliconflow.cn/v1', requires_key: true },
    { id: 'ollama', name: '本机 Ollama (免 Key)', subtitle: '本地 127.0.0.1:11434/v1', protocol: 'chat_completions', model: 'qwen2.5:7b', fast_model: 'qwen2.5:7b', reviewer_model: 'qwen2.5:7b', base_url: 'http://127.0.0.1:11434/v1', requires_key: false },
    { id: 'demo', name: '本地演示 Harness', subtitle: '免 Key 体验全部交互', protocol: 'demo', model: 'granuler-demo-r1', fast_model: 'granuler-demo-flash', reviewer_model: 'granuler-demo-critic', base_url: '', requires_key: false },
  ];

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal" onMouseDown={e => e.stopPropagation()}>
        <div className="modal-heading">
          <div>
            <div className="eyebrow">MULTI-PROVIDER HARNESS</div>
            <h2>设置与模型路由</h2>
            <p>支持多厂商协议兼容、主从快慢路由、第二模型挑刺及免 Key 本地演示。</p>
          </div>
          <button onClick={close}>×</button>
        </div>

        <div className="form-group">
          <label>服务商快捷预设</label>
          <div className="provider-options preset-grid">
            {presets.map(p => (
              <button
                key={p.id}
                type="button"
                className={form.protocol === p.protocol && form.model === p.model ? 'active' : ''}
                onClick={() =>
                  setForm({
                    ...form,
                    protocol: p.protocol,
                    model: p.model,
                    fast_model: p.fast_model,
                    reviewer_model: p.reviewer_model,
                    base_url: p.base_url,
                  })
                }
              >
                {p.name} <small>{p.subtitle}</small>
              </button>
            ))}
          </div>
        </div>

        <div className="form-group">
          <label>接口协议</label>
          <div className="protocol-tabs">
            <button type="button" className={form.protocol === 'responses' ? 'active' : ''} onClick={() => setForm({ ...form, protocol: 'responses' })}>
              Responses API
            </button>
            <button
              type="button"
              className={form.protocol === 'chat_completions' ? 'active' : ''}
              onClick={() => setForm({ ...form, protocol: 'chat_completions' })}
            >
              Chat Completions (/v1)
            </button>
            <button type="button" className={form.protocol === 'demo' ? 'active' : ''} onClick={() => setForm({ ...form, protocol: 'demo' })}>
              免 Key 演示模式
            </button>
          </div>
        </div>

        <div className="form-group">
          <label>
            API Key <span>{form.protocol === 'demo' ? '演示模式免填' : form.has_api_key ? '已配置' : '未配置'}</span>
          </label>
          <div className="key-input">
            <input
              type="password"
              className={form.has_api_key && !form.api_key ? 'masked-key' : ''}
              autoComplete="new-password"
              aria-label="API Key"
              placeholder={form.has_api_key ? '●'.repeat(form.api_key_length) : '输入你的 API Key'}
              value={form.api_key}
              onChange={e => setForm({ ...form, api_key: e.target.value })}
            />
            {(form.has_api_key || form.api_key) && (
              <button
                type="button"
                aria-label="删除 API Key"
                title="删除 API Key"
                disabled={working}
                onClick={() => {
                  if (form.has_api_key) void action('delete');
                  else setForm({ ...form, api_key: '' });
                }}
              >
                <TrashIcon size={15} strokeWidth={1.7} aria-hidden="true" />
              </button>
            )}
          </div>
          <small>连接本机 Ollama (127.0.0.1:11434) 或开启免 Key 演示模式时无需填写密钥。</small>
        </div>

        <div className="form-group">
          <label>主线模型名称</label>
          <input value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} placeholder="例如 deepseek-flash、gpt-4.1-mini 或 qwen2.5:7b" />
        </div>

        <div className="form-group">
          <label>
            API Base URL <span>可选</span>
          </label>
          <input value={form.base_url} onChange={e => setForm({ ...form, base_url: e.target.value })} placeholder="留空使用 OpenAI 官方地址，或填 /v1 兼容地址" />
        </div>

        <details className="routing-subbox">
          <summary>⚡ Harness 异构模型路由（文内快问 / 交叉挑刺）</summary>
          <div className="routing-grid">
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>文内快问模型</label>
              <input
                value={form.fast_model || ''}
                onChange={e => setForm({ ...form, fast_model: e.target.value })}
                placeholder="留空则复用主线模型"
              />
            </div>
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>交叉挑刺模型</label>
              <input
                value={form.reviewer_model || ''}
                onChange={e => setForm({ ...form, reviewer_model: e.target.value })}
                placeholder="点「换模型挑刺」时调用"
              />
            </div>
          </div>
        </details>

        <label className="check">
          <input type="checkbox" checked={form.search} onChange={e => setForm({ ...form, search: e.target.checked })} /> 默认启用联网搜索（Responses 协议下生效）
        </label>

        {status && <div className="settings-status">{status}</div>}
        <div className="modal-actions">
          <button className="secondary" onClick={() => action('test')} disabled={working}>
            测试连接
          </button>
          <button className="primary" onClick={() => action('save')} disabled={working}>
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
