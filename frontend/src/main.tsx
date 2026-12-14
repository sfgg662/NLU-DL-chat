import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import logo from '../images/logo.png';
import { createRoot } from 'react-dom/client';
import MarkdownMessage from './MarkdownMessage';
import { expandBranchToPointer, resizeBranchCorner } from './branchResize';
import type { BranchBounds } from './branchResize';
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
  LayersIcon,
  PinIcon,
  MergeIcon,
  UndoIcon,
  CloseIcon,
} from './Icons';
import ToolActivity, { type ToolEvent } from './ToolActivity';
import {
  BranchResolutionBar,
  IntentSelectionToolbar,
  QuoteBasketBar,
  RevisionDiffModal,
  SessionDistillModal,
  SourceSliceDrawer,
  TopologyTreePanel,
  detectSelectionKind,
  type AncestorCrumb,
  type CollectedQuote,
  type DocSliceItem,
  type HarnessMetrics,
  type PatchProposal,
  type RevisionDetail,
  type RootTurnItem,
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
  supports_oauth?: boolean;
  key_url?: string;
};
type Settings = {
  provider?: string;
  profile_exists?: boolean;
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
  is_configured?: boolean;
  presets?: Preset[];
};

function isLocalNoKeyUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

function settingsProvider(settings: Settings): string {
  if (settings.provider && ['deepseek', 'openai', 'openrouter', 'ollama', 'glm', 'qwen'].includes(settings.provider)) return settings.provider;
  const url = settings.base_url.toLowerCase();
  if (url.includes('openrouter.ai')) return 'openrouter';
  if (url.includes('deepseek.com') || (!url && settings.model.toLowerCase().startsWith('deepseek-'))) return 'deepseek';
  if (url.includes('bigmodel.cn')) return 'glm';
  if (url.includes('dashscope.aliyuncs.com') || url.includes('maas.aliyuncs.com')) return 'qwen';
  if (url && !url.includes('openai.com')) return 'ollama';
  return 'openai';
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function startOpenRouterOAuth() {
  const random = new Uint8Array(32);
  window.crypto.getRandomValues(random);
  const verifier = toBase64Url(random);
  window.sessionStorage.setItem('granuler_or_verifier', verifier);
  const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  const callbackUrl = `${window.location.origin}${window.location.pathname}`;
  const url = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callbackUrl)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`;
  window.location.assign(url);
}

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
    [, setNav] = useState<Nav[]>([]),
    [topologyOpen, setTopologyOpen] = useState(false),
    [activeRootUserId, setActiveRootUserId] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(defaults),
    [showSettings, setShowSettings] = useState(false),
    [settingsHint, setSettingsHint] = useState('');
  const [text, setText] = useState(''),
    [branchText, setBranchText] = useState(''),
    [search, setSearch] = useState(false);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    const resize = () => {
      input.style.height = '0px';
      input.style.height = `${Math.min(180, Math.max(48, input.scrollHeight))}px`;
      input.style.overflowY = input.scrollHeight > 180 ? 'auto' : 'hidden';
    };
    resize();
    const observer = new ResizeObserver(resize);
    if (input.parentElement) observer.observe(input.parentElement);
    return () => observer.disconnect();
  }, [text, current?.id]);
  const [draftFiles, setDraftFiles] = useState<Array<{ id: string; file: File }>>([]);
  const [topologyWidth, setTopologyWidth] = useState(318);
  const [images, setImages] = useState<File[]>([]),
    [branchImages, setBranchImages] = useState<File[]>([]);
  const imageInput = useRef<HTMLInputElement>(null),
    branchImageInput = useRef<HTMLInputElement>(null);
  const [reasoning, setReasoning] = useState(false);
  const [busy, setBusy] = useState<string | null>(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [branchToDelete, setBranchToDelete] = useState<string | null>(null);
  const [chatToDelete, setChatToDelete] = useState<string | null>(null);
  const [displayNotice, setDisplayNotice] = useState('');
  const [noticeHovered, setNoticeHovered] = useState(false);
  useEffect(() => {
    if (!notice || noticeHovered) return;
    const timer = window.setTimeout(() => setNotice(''), 1000);
    return () => window.clearTimeout(timer);
  }, [notice, noticeHovered]);
  useEffect(() => {
    if (notice) {
      setDisplayNotice(notice);
      return;
    }
    setNoticeHovered(false);
    const timer = window.setTimeout(() => setDisplayNotice(''), 220);
    return () => window.clearTimeout(timer);
  }, [notice]);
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
  const [cardSize, setCardSize] = useState({ width: 420, height: 445 });
  const [expandCard, setExpandCard] = useState(false);
  const [jumpTarget, setJumpTarget] = useState<string | null>(null);
  const [chatMenu, setChatMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null);
  const [renaming, setRenaming] = useState(false);

  // Harness state: Patch preview, Source Slice drawer, Distill modal, Multi-quote basket, Diff viewer
  const [patchProposal, setPatchProposal] = useState<PatchProposal | null>(null);
  const [patching, setPatching] = useState(false);
  const [collectedQuotes, setCollectedQuotes] = useState<CollectedQuote[]>([]);
  const [diffViewRev, setDiffViewRev] = useState<RevisionDetail | null>(null);
  const [sliceDrawer, setSliceDrawer] = useState<{ title: string; docType: string; slices: DocSliceItem[]; highlight?: string } | null>(null);
  const [distillData, setDistillData] = useState<{ title: string; markdown: string } | null>(null);

  const abort = useRef<AbortController | null>(null),
    closeTimer = useRef<number | undefined>(undefined),
    fileRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<Conversation | null>(current);
  currentRef.current = current;
  const drag = useRef<{ kind: 'draft' | 'card'; dx: number; dy: number } | null>(null);
  const cardSizeRef = useRef(cardSize);
  cardSizeRef.current = cardSize;
  const resizeCard = useRef<{ corner: string; x: number; y: number; left: number; top: number; right: number; bottom: number } | null>(null);
  const cardElement = useRef<HTMLDivElement>(null);
  const expandOrigin = useRef<BranchBounds | null>(null);

  useEffect(() => {
    setReasoning(/^(deepseek-|o[134](?:-|$)|gpt-(?:5|6)(?:[.\-]|$))/i.test(settings.model.trim()));
  }, [settings.model]);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (resizeCard.current) {
        const { corner, x, y, left, top, right, bottom } = resizeCard.current;
        const dx = e.clientX - x, dy = e.clientY - y;
        const bounds = resizeBranchCorner({ left, top, right, bottom }, corner, dx, dy, window.innerWidth, window.innerHeight);
        setCardPos({ x: bounds.left, y: bounds.top });
        setCardSize({ width: bounds.right - bounds.left, height: bounds.bottom - bounds.top });
        return;
      }
      if (!drag.current) return;
      const { kind, dx, dy } = drag.current;
      const width = kind === 'card' ? cardSizeRef.current.width : Math.min(460, window.innerWidth - 20),
        height = kind === 'card' ? cardSizeRef.current.height : 270;
      const pos = {
        x: Math.max(8, Math.min(window.innerWidth - width - 8, e.clientX - dx)),
        y: Math.max(8, Math.min(window.innerHeight - height - 8, e.clientY - dy)),
      };
      if (kind === 'card') setCardPos(pos);
      else setSelection(s => s && { ...s, ...pos });
    };
    const up = () => {
      drag.current = null;
      resizeCard.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);

  useEffect(() => {
    if (!expandCard) return;
    const move = (e: PointerEvent) => {
      const rect = cardElement.current?.getBoundingClientRect();
      const origin = expandOrigin.current;
      if (!rect || !origin) return;
      const { left, top, right, bottom } = expandBranchToPointer(origin, e.clientX, e.clientY, window.innerWidth, window.innerHeight);
      if (left === rect.left && top === rect.top && right === rect.right && bottom === rect.bottom) return;
      setCardPos({ x: left, y: top });
      setCardSize({ width: right - left, height: bottom - top });
    };
    const stop = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); setExpandCard(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpandCard(false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('contextmenu', stop, true);
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('contextmenu', stop, true); window.removeEventListener('keydown', escape); };
  }, [expandCard]);

  useEffect(() => { setExpandCard(false); }, [branchId]);

  useEffect(() => {
    const fit = () => {
      setExpandCard(false);
      setCardSize(size => ({ width: Math.min(size.width, window.innerWidth), height: Math.min(size.height, window.innerHeight) }));
      setCardPos(pos => ({ x: Math.max(0, Math.min(pos.x, window.innerWidth - Math.min(cardSizeRef.current.width, window.innerWidth))), y: Math.max(0, Math.min(pos.y, window.innerHeight - Math.min(cardSizeRef.current.height, window.innerHeight))) }));
    };
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  function startDrag(e: React.PointerEvent, kind: 'draft' | 'card') {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const root = e.currentTarget.parentElement!.getBoundingClientRect();
    drag.current = { kind, dx: e.clientX - root.left, dy: e.clientY - root.top };
    if (kind === 'card') setPinned(true);
    e.preventDefault();
  }

  function startCardResize(e: React.PointerEvent, corner: string) {
    if (e.button !== 0 || !cardElement.current) return;
    const rect = cardElement.current.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeCard.current = { corner, x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    setExpandCard(false);
    setPinned(true);
    window.clearTimeout(closeTimer.current);
    e.preventDefault();
    e.stopPropagation();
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
        const params = new URLSearchParams(window.location.search);
        const oauthCode = params.get('code');
        if (oauthCode) {
          const verifier = window.sessionStorage.getItem('granuler_or_verifier') || '';
          window.sessionStorage.removeItem('granuler_or_verifier');
          window.history.replaceState({}, '', window.location.pathname);
          const exchanged = await api<Settings>('/auth/openrouter/exchange', json('POST', { code: oauthCode, code_verifier: verifier }));
          setSettings({ ...exchanged, api_key: '' });
          setSearch(exchanged.search);
          setNotice('已连接 OpenRouter');
        } else {
          const s = await api<Settings>('/settings');
          setSettings({ ...s, api_key: '' });
          setSearch(s.search);
        }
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

  const isConfigured = settings.is_configured ?? (settings.has_api_key || isLocalNoKeyUrl(settings.base_url));

  function openSettingsModal(hint = '') {
    setSettingsHint(hint);
    setShowSettings(true);
  }

  function ensureConfigured(): boolean {
    if (isConfigured) return true;
    openSettingsModal('请先填写 API Key，或通过 OpenRouter 登录、连接本机 Ollama 后再开始对话。');
    return false;
  }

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
    setCollectedQuotes([]);
    setActiveRootUserId(null);
  }

  async function selectChat(id: string) {
    try {
      const loaded = await loadRoot(id);
      setDraftFiles([]);
      setImages([]);
      setBranchImages([]);
      setBranch(null);
      setBranchId(null);
      setSelection(null);
      setPatchProposal(null);
      setCollectedQuotes([]);
      setActiveRootUserId(null);
      if (loaded.tree && loaded.tree.length > 0 && window.innerWidth >= 1080) {
        setTopologyOpen(true);
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function deleteChat(id: string) {
    setChatToDelete(null);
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
        const id = crypto.randomUUID();
        setDraftFiles(files => [...files, { id, file }]);
        setCurrent(c =>
          c?.id === 'draft' ? { ...c, documents: [...c.documents, { id, filename: file.name, status: 'staged' }] } : c
        );
      }
      e.target.value = '';
      return;
    }
    const form = new FormData();
    form.append('root_id', current.id);
    form.append('file', file);
    setNotice('正在读取文档…');
    try {
      await api('/documents', { method: 'POST', body: form });
      await loadRoot(current.id);
      setNotice('文档已就绪');
    } catch (err) {
      setError(String(err));
      setNotice('');
    }
    e.target.value = '';
  }

  async function removeDocument(doc: Doc) {
    if (!current || busy) return;
    if (doc.status === 'staged') {
      setDraftFiles(files => files.filter(item => item.id !== doc.id));
      setCurrent(c => c?.id === 'draft' ? { ...c, documents: c.documents.filter(item => item.id !== doc.id) } : c);
      return;
    }
    try {
      await api(`/documents/${doc.id}`, { method: 'DELETE' });
      setCurrent(c => c ? { ...c, documents: c.documents.filter(item => item.id !== doc.id) } : c);
      setSliceDrawer(null);
    } catch (err) {
      setError(String(err));
    }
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
    const id = current?.id;
    if (!id || id === 'draft') return;
    try {
      const data = await api<{ title: string; markdown: string }>(`/conversations/${id}/distill`);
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
    if (!ensureConfigured()) return;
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
        if (isNew) for (const { file } of draftFiles) form.append('files', file);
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
    if (!ensureConfigured()) return;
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
    return topologyOpen && window.innerWidth > 960 ? topologyWidth + 12 : 16;
  }

  function pulseElement(el: HTMLElement | null) {
    if (!el) return;
    el.classList.remove('locate-pulse');
    void el.offsetWidth;
    el.classList.add('locate-pulse');
    window.setTimeout(() => el.classList.remove('locate-pulse'), 1600);
  }

  function locateMessage(messageId: string) {
    const el = document.getElementById('msg-' + messageId);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pulseElement(el);
  }

  function jumpToRootTurn(turn: RootTurnItem) {
    setActiveRootUserId(turn.userId);
    const userEl = document.getElementById('msg-' + turn.userId);
    const asstEl = turn.assistantId ? document.getElementById('msg-' + turn.assistantId) : null;
    (userEl || asstEl)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pulseElement(userEl);
    if (asstEl) pulseElement(asstEl);
  }

  function collectCurrentSelection() {
    if (!selection || selection.fromInline) return;
    const cleanQuote = selection.quote.trim();
    if (!cleanQuote) return;
    setCollectedQuotes(prev => {
      if (prev.some(q => q.messageId === selection.messageId && q.quote === cleanQuote)) return prev;
      if (prev.length >= 5) {
        setNotice('引用篮最多支持同时关联 5 处片段');
        return prev;
      }
      const next = [
        ...prev,
        {
          id: crypto.randomUUID(),
          sourceConversationId: selection.sourceConversationId,
          messageId: selection.messageId,
          start: selection.start,
          end: selection.end,
          quote: cleanQuote,
        },
      ];
      setNotice(`已加入引用篮（共 ${next.length} 处）`);
      return next;
    });
    setSelection(null);
    setAsking(false);
    window.getSelection()?.removeAllRanges();
  }

  function buildMultiQuotePrompt(userQuestion: string, quotes: CollectedQuote[]): string {
    if (!quotes.length) return userQuestion;
    const header = quotes.map((q, idx) => `> 引用 ${idx + 1}：${q.quote.replace(/\n+/g, ' ')}`).join('\n\n');
    return `请结合以下多处片段回答问题：\n\n${header}\n\n${userQuestion.trim()}`;
  }

  async function sendMainMessage() {
    if (!current) return;
    const trimmed = text.trim();
    if (!trimmed && !images.length) return;
    if (collectedQuotes.length > 0) {
      const payload = buildMultiQuotePrompt(trimmed || '请对比并说明这些片段之间的关联。', collectedQuotes);
      setCollectedQuotes([]);
      await send(current.id, payload, false);
    } else {
      await send(current.id, text, false);
    }
  }

  async function askInlineMultiQuotes() {
    if (!current || !collectedQuotes.length) return;
    if (!ensureConfigured()) return;
    const primary = collectedQuotes[0];
    const questionText = buildMultiQuotePrompt(
      text.trim() || '请结合以上几处片段，对比它们之间的联系与异同，并指出是否存在遗漏或冲突。',
      collectedQuotes
    );
    try {
      const result = await api<{ id: string }>(
        '/conversations/' + primary.sourceConversationId + '/branches',
        json('POST', {
          source_message_id: primary.messageId,
          start_offset: primary.start,
          end_offset: primary.end,
          quote: primary.quote,
          coordinate_type: 'rendered',
          branch_kind: 'ask',
        })
      );
      const anchorEl = document.getElementById('msg-' + primary.messageId);
      setCollectedQuotes([]);
      setText('');
      await loadRoot(current.id);
      await openBranch(result.id, anchorEl, true);
      await send(result.id, questionText, true);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function openBranch(id: string, el?: HTMLElement | null, pin = false) {
    window.clearTimeout(closeTimer.current);
    if (id !== branchId) {
      setBranchImages([]);
      setBranchText('');
      setPatchProposal(null);
    }
    const cardWidth = Math.min(cardSize.width, window.innerWidth - 20);
    const cardHeight = Math.min(cardSize.height, window.innerHeight - 24);
    const maxLeft = Math.max(10, window.innerWidth - rightSafeBound() - cardWidth - 10);
    if (el) {
      const r = el.getBoundingClientRect();
      setCardPos({
        x: Math.max(16, Math.min(maxLeft, r.right + 10)),
        y: Math.max(8, Math.min(window.innerHeight - cardHeight - 8, r.top)),
      });
    } else if (!cardPos.x && !cardPos.y) {
      setCardPos({ x: maxLeft, y: Math.min(88, Math.max(8, window.innerHeight - cardHeight - 8)) });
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
    setActiveRootUserId(null);
    // For nested L2/L3 branches, trace up to the L1 root branch to locate the exact highlight in the main answer!
    let rootBranch = node;
    const treeList = current?.tree || [];
    let guard = 0;
    while (rootBranch.depth > 1 && guard < 8) {
      guard += 1;
      const parentNode = treeList.find(t => t.id === rootBranch.parent_id);
      if (!parentNode) break;
      rootBranch = parentNode;
    }
    const marker =
      (document.querySelector(`[data-branches~="${node.id}"]`) as HTMLElement | null) ||
      (document.querySelector(`[data-branches~="${rootBranch.id}"]`) as HTMLElement | null);
    const msgEl = document.getElementById('msg-' + rootBranch.source_message_id);
    const target = marker || msgEl;
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pulseElement(marker || msgEl);
    if (marker && msgEl) pulseElement(msgEl);
    await openBranch(node.id, target, true);
  }

  async function deleteBranch(targetBranchId: string) {
    if (!current || busy) return;
    setBranchToDelete(null);
    try {
      const result = await api<{ deleted_ids: string[] }>(`/branches/${targetBranchId}`, { method: 'DELETE' });
      if (branchId && result.deleted_ids.includes(branchId)) {
        setBranchId(null);
        setBranch(null);
        setSelection(null);
        setPatchProposal(null);
      }
      await loadRoot(current.id);
      setNotice('分支已删除');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function toggleBranchMemory(targetBranchId: string, include: boolean) {
    if (!current) return;
    try {
      await api(`/branches/${targetBranchId}/memory`, json('PATCH', { include_in_main: include }));
      await loadRoot(current.id);
      if (branchId === targetBranchId) await loadBranch(targetBranchId);
      setNotice(include ? '已纳入主对话参考记忆' : '已移出主对话参考记忆');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function foldBranchAnnotation() {
    if (!branchId || !current || patching) return;
    setPatching(true);
    try {
      await api(`/branches/${branchId}/annotate`, json('POST', { note: '' }));
      await loadRoot(current.id);
      await loadBranch(branchId);
      setNotice('已存为批注');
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
      setNotice('已更新原回答');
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
      setDiffViewRev(null);
      await loadRoot(current.id);
      if (branchId) await loadBranch(branchId);
      setNotice('已撤销修订');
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

    return (
      <div className={'message ' + m.role} id={'msg-' + m.id} key={m.id}>
        <div className="avatar">{m.role === 'user' ? '你' : <img src={logo} alt="" />}</div>
        <div className="message-body">
          <div className="message-label">
            {m.role === 'user' ? '你' : 'Granuler'}
            {m.role === 'assistant' && m.model_used && settings.reviewer_model && m.model_used === settings.reviewer_model && m.model_used !== settings.model && (
              <span className="msg-model-badge">{m.model_used}</span>
            )}
            {m.status === 'generating' && <span className="muted"> 正在生成…</span>}
          </div>

          {m.reasoning || thinkingEvents.length ? (
            <ReasoningSummary text={m.reasoning || ''} kind={m.reasoning_kind} events={thinkingEvents} />
          ) : (
            !!m.reasoning_requested && (
              <div className="reasoning-box">{m.status === 'generating' ? '✧ 正在等待思考内容…' : '✧ 模型未返回可显示的思考内容'}</div>
            )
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
            className="message-text markdown"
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
            <MarkdownMessage content={m.content} anchors={m.role === 'assistant' ? anchors : []} />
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
                    <strong>批注：</strong>{a.resolution_note}
                  </span>
                </button>
              ))}
              {m.revisions?.map(rev => (
                <div key={rev.id} className="inline-revision-strip" data-testid={`inline-revision-${rev.id}`}>
                  <span>
                    <MergeIcon size={12} />
                    <strong>已更新：</strong>
                    {rev.summary}
                  </span>
                  <div className="rev-strip-actions">
                    <button type="button" className="undo-rev-btn" onClick={() => setDiffViewRev(rev)} data-testid={`compare-revision-${rev.id}`}>
                      对比
                    </button>
                    <button type="button" className="undo-rev-btn" onClick={() => undoMessageRevision(rev.id)} data-testid={`undo-revision-${rev.id}`}>
                      <UndoIcon size={11} /> 撤销
                    </button>
                  </div>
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
  const rootTurns: RootTurnItem[] = [];
  if (current) {
    for (let i = 0; i < current.messages.length; i++) {
      const m = current.messages[i];
      if (m.role !== 'user') continue;
      const next = current.messages[i + 1];
      rootTurns.push({
        userId: m.id,
        assistantId: next?.role === 'assistant' ? next.id : undefined,
        question: m.content.trim() || '[图片]',
      });
    }
  }
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon">
            <img src={logo} alt="Granuler 标志" />
          </span>
          <div>Granuler</div>
        </div>
        <button className="new-chat" onClick={createChat}>
          <PlusIcon size={17} aria-hidden="true" /> 新建对话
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
          {!list.length && <div className="side-hint">你的阅读记录会出现在这里</div>}
        </div>

        {current && (
          <div className="documents">
            <div className="section-label">
              参考文档{' '}
              <button onClick={() => fileRef.current?.click()} title="上传 PDF / Word / Markdown / 代码">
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
            {current.documents.map(d => (
              <div
                className={`doc ${d.status === 'ready' ? 'doc-clickable' : ''}`}
                key={d.id}
                onClick={() => d.status === 'ready' && openDocumentSlices(d.id)}
                title={d.status === 'ready' ? `${d.filename}（点击查看内容）` : d.filename}
                data-testid={`doc-item-${d.filename}`}
              >
                <FileIcon size={15} aria-hidden="true" />
                <span>{d.filename}</span>
                <i>{d.status === 'staged' ? '待发送' : '已就绪'}</i>
                <button type="button" className="doc-remove" aria-label={`移除文档 ${d.filename}`} title="移除文档" disabled={!!busy}
                  onClick={e => { e.stopPropagation(); void removeDocument(d); }}><CloseIcon size={14} aria-hidden="true" /></button>
              </div>
            ))}
            {!current.documents.length && (
              <button className="upload" onClick={() => fileRef.current?.click()}>
                ＋ 上传 PDF / 文档 / 代码
              </button>
            )}
          </div>
        )}

        <button className="settings-button" onClick={() => openSettingsModal()}>
          <GearIcon size={18} aria-hidden="true" /> <span>设置</span>
          <ChevronRightIcon size={16} aria-hidden="true" />
        </button>
        <div className="local-label">● 本地工作空间</div>
      </aside>

      <main className="main">
        <header>
          <div>
            <strong>{current?.title_status === 'pending' ? <TitleLoading /> : current?.title || '你的阅读工作台'}</strong>
            {!current && <small>一个更从容的阅读空间</small>}
          </div>
          <div className="header-actions">
            {current && (
              <button
                type="button"
                className={`header-tree-toggle ${topologyOpen ? 'active' : ''}`}
                onClick={() => setTopologyOpen(o => !o)}
                title={topologyOpen ? '收起右侧思考脉络' : '展开右侧思考脉络'}
                data-testid="header-topology-toggle"
              >
                <LayersIcon size={13} aria-hidden="true" />
                思考脉络{current.tree && current.tree.length > 0 ? ` (${current.tree.length})` : ''}
              </button>
            )}
            <span
              className={`model-pill clickable-pill ${!isConfigured ? 'unconfigured-pill' : ''}`}
              onClick={() => openSettingsModal()}
              title={isConfigured ? '点击修改模型设置' : '点击配置模型'}
            >
              ✦ {isConfigured ? settings.model : '配置模型'}
            </span>
          </div>
        </header>

        {error && (
          <div className="alert" role="alert">
            {error}
            <button onClick={() => setError('')}>×</button>
          </div>
        )}
        {displayNotice && (
          <div className={`notice ${notice ? 'notice-enter' : 'notice-exit'}`} onClick={() => setNotice('')}
            onMouseEnter={() => setNoticeHovered(true)} onMouseLeave={() => setNoticeHovered(false)}>
            {displayNotice} ×
          </div>
        )}

        {!current ? (
          <div className="welcome">
            <div className="welcome-icon">
              <img src={logo} alt="" />
            </div>
            <div className="eyebrow">YOUR THINKING SPACE</div>
            <h1>让每个问题，都有自己的位置。</h1>
            <p>
              阅读长篇回答时，框选不理解的内容，在原处展开一段新的对话。思路不必再被滚动打断。
            </p>
            <button className="primary" onClick={createChat}>
              开始一段新对话 <span>→</span>
            </button>
            <div className="steps">
              <div className="steps-clickable" onClick={() => openSettingsModal()} role="button" tabIndex={0}>
                <b>01</b>
                <strong>配置模型</strong>
                <small>{isConfigured ? `已连接 ${settings.model}` : '在设置中填写 API Key'}</small>
              </div>
              <div>
                <b>02</b>
                <strong>上传文档</strong>
                <small>添加 PDF、Word、Markdown 或代码作为参考</small>
              </div>
              <div>
                <b>03</b>
                <strong>框选追问</strong>
                <small>在上下文中探索细节</small>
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
                    <h2>今天想读懂什么？</h2>
                    <p>上传一份文档，或者直接输入你的问题。</p>
                    <div className="hint-card">
                      {isConfigured
                        ? '小提示：框选回答中的文字，就能在原处追问。'
                        : '请先在设置中配置 API Key 或登录模型服务，即可开始对话。'}
                    </div>
                  </div>
                )}
                {current.messages.map(m => messageView(m))}
              </div>
            </div>
            <div className="composer-wrap">
              <QuoteBasketBar
                quotes={collectedQuotes}
                onLocateQuote={locateMessage}
                onRemoveQuote={qid => setCollectedQuotes(qs => qs.filter(q => q.id !== qid))}
                onClearAll={() => setCollectedQuotes([])}
                onAskInlineMulti={() => void askInlineMultiQuotes()}
              />
              <div className="composer">
                <ImageAttachments files={images} remove={index => setImages(images.filter((_, i) => i !== index))} />
                <textarea
                  ref={composerInput}
                  aria-label="对话输入"
                  onPaste={e => pasteImages(e, false)}
                  placeholder={collectedQuotes.length ? '针对上方已选的跨段引用输入你的问题…' : '提出你的问题，或请 Granuler 帮你阅读文档…'}
                  value={text}
                  onChange={e => setText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void sendMainMessage();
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
                  <button className={'search-toggle ' + (search ? 'on' : '')} aria-pressed={search} onClick={() => setSearch(!search)}>
                    <SearchIcon size={14} aria-hidden="true" /> 联网搜索
                  </button>
                  <button
                    className={'search-toggle ' + (reasoning ? 'on' : '')}
                    aria-pressed={reasoning}
                    onClick={() => setReasoning(!reasoning)}
                    title={settings.provider === 'glm' && /^glm-5\.(?:3|4)(?:$|-)/i.test(settings.model) ? '当前模型始终启用思考；此按钮控制是否显示思考内容' : '开启时请求模型的深度思考过程或摘要'}
                  >
                    ✧ 深度思考
                  </button>
                  <span>Enter 发送 · Shift + Enter 换行</span>
                  {busy ? (
                    <button className="send" onClick={() => abort.current?.abort()} title="停止生成">
                      <StopIcon size={13} fill="currentColor" aria-hidden="true" />
                    </button>
                  ) : (
                    <button className="send" disabled={!text.trim() && !images.length} onClick={() => void sendMainMessage()} title="发送">
                      <ArrowUpIcon size={18} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
              <div className="disclaimer">AI 生成的内容可能存在错误，请核对重要信息。</div>
            </div>
          </>
        )}
      </main>

      {current && (
        <TopologyTreePanel
          open={topologyOpen}
          width={topologyWidth}
          onResize={setTopologyWidth}
          onClose={() => setTopologyOpen(false)}
          rootTurns={rootTurns}
          tree={current.tree || []}
          activeBranchId={branchId}
          activeRootUserId={activeRootUserId}
          onSelectRootTurn={jumpToRootTurn}
          onSelectBranchNode={jumpToTreeNode}
          onToggleBranchMemory={(bid, inc) => void toggleBranchMemory(bid, inc)}
          onDeleteBranch={setBranchToDelete}
          deleteDisabled={!!busy}
          onOpenDistill={openDistillModal}
        />
      )}

      {selection &&
        (!asking ? (
          <IntentSelectionToolbar
            x={selection.x}
            y={selection.y}
            kind={selection.kind}
            depthLabel={selection.fromInline ? '次级追问' : '文内提问'}
            allowCollectQuote={!selection.fromInline}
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
            onCollectQuote={collectCurrentSelection}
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
              <p>你想了解这段内容的什么？</p>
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
          ref={cardElement}
          className={`branch-card harness-branch-card ${expandCard ? 'branch-expand-mode' : ''}`}
          style={{ left: cardPos.x, top: cardPos.y, width: cardSize.width, height: cardSize.height }}
          onContextMenu={e => {
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            expandOrigin.current = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
            window.clearTimeout(closeTimer.current);
            setPinned(true);
            setExpandCard(true);
          }}
          onMouseEnter={() => window.clearTimeout(closeTimer.current)}
          onMouseLeave={leaveCard}
          data-testid="active-branch-card"
        >
          {(['nw', 'ne', 'sw', 'se'] as const).map(corner => (
            <div key={corner} className={`branch-resize-handle branch-resize-${corner}`} onPointerDown={e => startCardResize(e, corner)} aria-hidden="true" />
          ))}
          <div className="branch-head drag-handle" onPointerDown={e => startDrag(e, 'card')}>
            <div>
              <span>✦</span>
              <strong>{currentBranchDepth > 1 ? `第 ${currentBranchDepth} 层对话` : '文内对话'}</strong>
              <small>{expandCard ? '右键结束缩放' : '右键开启跟随缩放'}</small>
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
            <div className="branch-breadcrumbs" role="navigation" aria-label="多级对话路径" data-testid="branch-breadcrumbs">
              {branch.ancestors.map((crumb, idx) => {
                const isLast = idx === branch.ancestors!.length - 1;
                const isRoot = !crumb.parent_id;
                return (
                  <React.Fragment key={crumb.id}>
                    {idx > 0 && <span className="crumb-sep">/</span>}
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
                      {isRoot ? '主对话' : crumb.label}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          <div className="branch-quote">{activeQuote}</div>

          <div className="branch-messages">{branch.messages.map(m => messageView(m, true))}</div>

          {selection && asking && selection.fromInline && (
            <div className="inline-nested-draft" data-testid="inline-nested-draft">
              <div className="inline-nested-head">
                <span>针对「{selection.quote.slice(0, 28)}{selection.quote.length > 28 ? '…' : ''}」继续追问</span>
                <button type="button" onClick={() => { setSelection(null); setAsking(false); }} aria-label="取消追问">×</button>
              </div>
              <div className="inline-nested-row">
                <input
                  autoFocus
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  placeholder="输入你的问题…"
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void createBranch();
                    }
                  }}
                />
                <button type="button" className="primary compact-btn" disabled={!draft.trim() || !!busy} onClick={createBranch}>
                  发送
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
              placeholder="继续追问…"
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
              setChatToDelete(id);
            }}
          >
            <TrashIcon size={15} strokeWidth={1.7} aria-hidden="true" />
            删除
          </button>
        </div>
      )}

      {(branchToDelete || chatToDelete) && (
        <div className="modal-backdrop" onMouseDown={() => { setBranchToDelete(null); setChatToDelete(null); }}>
          <div className="modal branch-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-dialog-title" onMouseDown={e => e.stopPropagation()}>
            <div className="modal-heading">
              <div>
                <h2 id="delete-dialog-title">{chatToDelete ? '删除会话？' : '删除分支？'}</h2>
                <p>{chatToDelete ? '此会话及其文档和所有文内问答将被删除。' : '此分支及其所有下级分支将被删除。已应用到原回答的修改会保留。'}</p>
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="secondary" onClick={() => { setBranchToDelete(null); setChatToDelete(null); }}>取消</button>
              <button type="button" className="primary branch-delete-confirm" onClick={() => { if (chatToDelete) void deleteChat(chatToDelete); else if (branchToDelete) void deleteBranch(branchToDelete); }}>删除</button>
            </div>
          </div>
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
          initialHint={settingsHint}
          close={() => {
            setShowSettings(false);
            setSettingsHint('');
          }}
          saved={s => {
            setSettings(s);
            setSearch(s.search);
          }}
        />
      )}

      {diffViewRev && (
        <RevisionDiffModal
          revision={diffViewRev}
          busy={patching}
          onUndo={id => void undoMessageRevision(id)}
          onClose={() => setDiffViewRev(null)}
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

function SettingsDialog({
  settings,
  initialHint,
  close,
  saved,
}: {
  settings: Settings;
  initialHint?: string;
  close: () => void;
  saved: (s: Settings) => void;
}) {
  const [form, setForm] = useState<Settings>({
    protocol: settings.protocol === 'chat_completions' ? 'chat_completions' : 'responses',
    fast_model: settings.fast_model || '',
    reviewer_model: settings.reviewer_model || '',
    ...settings,
    provider: settingsProvider(settings),
    api_key: '',
  });
  const [status, setStatus] = useState(initialHint || ''),
    [working, setWorking] = useState(false);
  const drafts = useRef<Record<string, Settings>>({});

  async function action(kind: 'save' | 'test' | 'delete') {
    setWorking(true);
    setStatus('');
    try {
      if (kind === 'test') {
        await api('/settings/test', json('POST', form));
        setStatus('连接成功，模型可以使用。');
      } else if (kind === 'delete') {
        const s = await api<Settings>(`/settings/api-key?provider=${encodeURIComponent(form.provider || 'openai')}`, { method: 'DELETE' });
        const updated = { ...form, api_key: '', has_api_key: false, api_key_length: 0, has_reviewer_key: false, reviewer_api_key: '', is_configured: s.is_configured };
        setForm(updated);
        drafts.current[form.provider || 'openai'] = updated;
        if (s.provider === settingsProvider(settings)) saved({ ...s, api_key: '' });
        setStatus('API Key 已删除。');
      } else {
        const s = await api<Settings>('/settings', json('PUT', form));
        saved({ ...s, api_key: '' });
        setForm({ ...s, api_key: '' });
        drafts.current[s.provider || 'openai'] = { ...s, api_key: '' };
        setStatus('设置已保存。');
      }
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  const quickPresets: Preset[] = [
    { id: 'deepseek', name: 'DeepSeek', subtitle: 'deepseek-flash', protocol: 'responses', model: 'deepseek-flash', fast_model: 'deepseek-flash', reviewer_model: 'deepseek-flash', base_url: 'https://api.deepseek.com', requires_key: true, key_url: 'https://platform.deepseek.com/api_keys' },
    { id: 'openai', name: 'OpenAI', subtitle: 'gpt-4.1-mini', protocol: 'responses', model: 'gpt-4.1-mini', fast_model: 'gpt-4.1-mini', reviewer_model: 'gpt-4.1', base_url: '', requires_key: true, key_url: 'https://platform.openai.com/api-keys' },
    { id: 'openrouter', name: 'OpenRouter', subtitle: '支持官方入口登录', protocol: 'chat_completions', model: 'openai/gpt-4.1-mini', fast_model: 'openai/gpt-4.1-mini', reviewer_model: 'anthropic/claude-3.7-sonnet', base_url: 'https://openrouter.ai/api/v1', requires_key: true, supports_oauth: true, key_url: 'https://openrouter.ai/keys' },
    { id: 'glm', name: 'GLM', subtitle: '智谱开放平台', protocol: 'chat_completions', model: 'glm-5.4', fast_model: 'glm-5.4', reviewer_model: 'glm-5.4', base_url: 'https://open.bigmodel.cn/api/paas/v4', requires_key: true, key_url: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys' },
    { id: 'qwen', name: 'Qwen', subtitle: '阿里云百炼', protocol: 'chat_completions', model: 'qwen3.7-plus', fast_model: 'qwen3.7-plus', reviewer_model: 'qwen3.7-plus', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', requires_key: true, key_url: 'https://help.aliyun.com/zh/model-studio/get-api-key' },
    { id: 'ollama', name: '兼容接口 / Ollama', subtitle: 'Chat API (/v1)', protocol: 'chat_completions', model: 'qwen2.5:7b', fast_model: 'qwen2.5:7b', reviewer_model: 'qwen2.5:7b', base_url: 'http://127.0.0.1:11434/v1', requires_key: false },
  ];
  const matchedPreset = quickPresets.find(p => p.id === form.provider);

  async function selectPreset(p: Preset) {
    if (working || p.id === form.provider) return;
    drafts.current[settingsProvider(form)] = form;
    setWorking(true);
    setStatus('');
    try {
      const cached = drafts.current[p.id];
      if (cached?.provider === p.id) {
        setForm(cached);
      } else {
        const profile = await api<Settings>(`/settings?provider=${encodeURIComponent(p.id)}`);
        if (profile.provider !== p.id || typeof profile.profile_exists !== 'boolean') {
          throw new Error('后端配置接口版本不匹配，请重启后端后重试。');
        }
        const next: Settings = profile.profile_exists ? { ...profile, api_key: '' } : {
          ...defaults, provider: p.id, protocol: p.protocol, model: p.model, fast_model: p.fast_model,
          reviewer_model: p.reviewer_model, base_url: p.base_url,
        };
        drafts.current[p.id] = next;
        setForm(next);
      }
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal" onMouseDown={e => e.stopPropagation()}>
        <div className="modal-heading">
          <div>
            <div className="eyebrow">PERSONALIZE YOUR SPACE</div>
            <h2>设置</h2>
            <p>配置你的模型连接，开始阅读与思考。</p>
          </div>
          <button onClick={close}>×</button>
        </div>

        <div className="form-group">
          <label>快速配置</label>
          <div className="provider-options preset-grid">
            {quickPresets.map(p => (
              <button
                key={p.id}
                type="button"
                className={form.provider === p.id ? 'active' : ''}
                aria-pressed={form.provider === p.id}
                disabled={working}
                onClick={() => void selectPreset(p)}
              >
                {p.name} <small>{p.subtitle}</small>
              </button>
            ))}
          </div>
        </div>

        <div className="form-group">
          <label>
            <span>API Key</span>
            <span>
              {form.has_api_key ? '已配置' : isLocalNoKeyUrl(form.base_url) ? '本机免填' : '未配置'}
              {form.base_url.includes('openrouter.ai') ? (
                <button type="button" className="key-console-link" onClick={() => void startOpenRouterOAuth()} data-testid="openrouter-oauth-btn">
                  OpenRouter 登录 →
                </button>
              ) : matchedPreset?.key_url ? (
                <a className="key-console-link" href={matchedPreset.key_url} target="_blank" rel="noreferrer">
                  获取 Key ↗
                </a>
              ) : (
                <button type="button" className="key-console-link" onClick={() => void startOpenRouterOAuth()} data-testid="openrouter-oauth-btn">
                  OpenRouter 登录 →
                </button>
              )}
            </span>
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
        </div>

        <div className="form-group">
          <label>模型名称</label>
          <input value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} placeholder="例如 deepseek-flash 或 gpt-4.1-mini" />
        </div>

        <details className="routing-subbox">
          <summary>高级设置</summary>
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
            </div>
          </div>
          <div className="form-group">
            <label>
              API Base URL <span>可选</span>
            </label>
            <input value={form.base_url} onChange={e => setForm({ ...form, base_url: e.target.value })} placeholder="使用 OpenAI 默认地址，或填写兼容接口地址" />
          </div>
          <div className="routing-grid">
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>文内问答模型</label>
              <input value={form.fast_model || ''} onChange={e => setForm({ ...form, fast_model: e.target.value })} placeholder="留空复用主模型" />
            </div>
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>独立复核模型</label>
              <input value={form.reviewer_model || ''} onChange={e => setForm({ ...form, reviewer_model: e.target.value })} placeholder="留空复用主模型" />
            </div>
          </div>
        </details>

        <label className="check">
          <input type="checkbox" checked={form.search} onChange={e => setForm({ ...form, search: e.target.checked })} /> 默认启用联网搜索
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
