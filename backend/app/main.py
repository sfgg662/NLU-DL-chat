import base64
import json
import re
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request as UrlRequest, urlopen

import fitz
from fastapi import FastAPI, HTTPException, UploadFile, File, Form
from fastapi.responses import Response, StreamingResponse
from openai import OpenAI
from pydantic import BaseModel

from backend.app.harness import (
    PROVIDER_PRESETS,
    compile_distilled_markdown,
    compress_branch_turn_summary,
    compute_harness_metrics,
    flatten_input_for_chat_completions,
    parse_document_bytes,
    retrieve_chunks_hybrid,
    summarize_branch_fallback,
)

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data'
DATA.mkdir(exist_ok=True)
DB = DATA / 'paper-chat.sqlite3'
CONFIG = DATA / 'settings.json'
app = FastAPI(title='Granuler API')


@contextmanager
def db():
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def ensure_schema(c: sqlite3.Connection):
    c.executescript('''
    CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, root_id TEXT NOT NULL, parent_id TEXT, anchor_id TEXT, title TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'complete', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS anchors(id TEXT PRIMARY KEY, source_message_id TEXT NOT NULL, start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL, quote TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, root_id TEXT NOT NULL, filename TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chunks(id TEXT PRIMARY KEY, document_id TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS message_images(id TEXT PRIMARY KEY, message_id TEXT NOT NULL, filename TEXT NOT NULL, media_type TEXT NOT NULL, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS document_meta(document_id TEXT PRIMARY KEY, doc_type TEXT NOT NULL DEFAULT 'pdf');
    CREATE TABLE IF NOT EXISTS chunk_meta(chunk_id TEXT PRIMARY KEY, locator TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS message_revisions(
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        branch_id TEXT,
        old_quote TEXT NOT NULL,
        new_text TEXT NOT NULL,
        summary TEXT NOT NULL,
        previous_content TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    ''')
    msg_cols = {r['name'] for r in c.execute('PRAGMA table_info(messages)')}
    if 'reasoning' not in msg_cols:
        c.execute("ALTER TABLE messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT ''")
    if 'reasoning_requested' not in msg_cols:
        c.execute('ALTER TABLE messages ADD COLUMN reasoning_requested INTEGER NOT NULL DEFAULT 0')
    if 'reasoning_kind' not in msg_cols:
        c.execute("ALTER TABLE messages ADD COLUMN reasoning_kind TEXT NOT NULL DEFAULT 'summary'")
    if 'tool_events' not in msg_cols:
        c.execute("ALTER TABLE messages ADD COLUMN tool_events TEXT NOT NULL DEFAULT '[]'")
    if 'model_used' not in msg_cols:
        c.execute("ALTER TABLE messages ADD COLUMN model_used TEXT NOT NULL DEFAULT ''")
    if 'retrieval_meta' not in msg_cols:
        c.execute("ALTER TABLE messages ADD COLUMN retrieval_meta TEXT NOT NULL DEFAULT '{}'")

    anc_cols = {r['name'] for r in c.execute('PRAGMA table_info(anchors)')}
    if 'coordinate_type' not in anc_cols:
        c.execute("ALTER TABLE anchors ADD COLUMN coordinate_type TEXT NOT NULL DEFAULT 'raw'")

    conv_cols = {r['name'] for r in c.execute('PRAGMA table_info(conversations)')}
    if 'title_status' not in conv_cols:
        c.execute("ALTER TABLE conversations ADD COLUMN title_status TEXT NOT NULL DEFAULT 'ready'")
    if 'depth' not in conv_cols:
        c.execute('ALTER TABLE conversations ADD COLUMN depth INTEGER NOT NULL DEFAULT 0')
    if 'resolution_state' not in conv_cols:
        c.execute("ALTER TABLE conversations ADD COLUMN resolution_state TEXT NOT NULL DEFAULT 'open'")
    if 'resolution_note' not in conv_cols:
        c.execute("ALTER TABLE conversations ADD COLUMN resolution_note TEXT NOT NULL DEFAULT ''")
    if 'branch_kind' not in conv_cols:
        c.execute("ALTER TABLE conversations ADD COLUMN branch_kind TEXT NOT NULL DEFAULT 'ask'")
    if 'include_in_main' not in conv_cols:
        c.execute('ALTER TABLE conversations ADD COLUMN include_in_main INTEGER NOT NULL DEFAULT 0')


with db() as _init_conn:
    ensure_schema(_init_conn)
    _init_conn.execute("UPDATE conversations SET title_status='ready' WHERE title_status='pending'")


def uid():
    return uuid.uuid4().hex


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


def field(value, name, default=None):
    return value.get(name, default) if isinstance(value, dict) else getattr(value, name, default)


def add_citation(sources, annotation):
    citation = field(annotation, 'url_citation') or annotation
    url = field(citation, 'url')
    if not isinstance(url, str):
        return
    try:
        parsed = urlparse(url)
        if parsed.scheme in ('http', 'https') and parsed.netloc and url not in sources:
            sources.append(url)
    except ValueError:
        pass


PROVIDER_IDS = {'deepseek', 'openai', 'openrouter', 'ollama', 'glm', 'qwen'}


def infer_provider(config):
    url = str(config.get('base_url') or '').lower()
    model = str(config.get('model') or '').lower()
    if 'openrouter.ai' in url:
        return 'openrouter'
    if 'deepseek.com' in url or (not url and model.startswith('deepseek-')):
        return 'deepseek'
    if 'bigmodel.cn' in url:
        return 'glm'
    if 'dashscope.aliyuncs.com' in url or 'maas.aliyuncs.com' in url:
        return 'qwen'
    if url and 'openai.com' not in url:
        return 'ollama'
    return 'openai'


def settings_store():
    try:
        data = json.loads(CONFIG.read_text(encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        data = {}
    if isinstance(data.get('profiles'), dict):
        return data
    provider = infer_provider(data)
    return {'active_provider': provider, 'profiles': {provider: data} if data else {}}


def settings(provider=None):
    store = settings_store()
    provider = provider or store.get('active_provider', 'openai')
    profiles = store.get('profiles', {})
    return {**profiles.get(provider, {}), 'provider': provider, '_profile_exists': provider in profiles}


def write_profile(provider, profile, *, activate=False):
    store = settings_store()
    store.setdefault('profiles', {})[provider] = {k: v for k, v in profile.items() if k not in ('provider', '_profile_exists')}
    if activate:
        store['active_provider'] = provider
    CONFIG.write_text(json.dumps(store, ensure_ascii=False), encoding='utf-8')


def is_local_no_key_url(base_url: str) -> bool:
    if not base_url:
        return False
    try:
        host = (urlparse(base_url).hostname or '').lower()
        return host in ('127.0.0.1', 'localhost', '::1')
    except ValueError:
        return False


def public_settings(s):
    protocol = s.get('protocol', 'responses')
    if protocol not in ('responses', 'chat_completions'):
        protocol = 'responses'
    base_url = s.get('base_url', '')
    has_key = bool(s.get('api_key'))
    return {
        'provider': s.get('provider', infer_provider(s)),
        'profile_exists': s.get('_profile_exists', True),
        'protocol': protocol,
        'model': s.get('model', 'gpt-4.1-mini'),
        'fast_model': s.get('fast_model', ''),
        'reviewer_model': s.get('reviewer_model', ''),
        'reviewer_base_url': s.get('reviewer_base_url', ''),
        'has_reviewer_key': bool(s.get('reviewer_api_key')),
        'base_url': base_url,
        'search': s.get('search', False),
        'has_api_key': has_key,
        'api_key_length': len(s.get('api_key', '')),
        'is_configured': has_key or is_local_no_key_url(base_url),
        'presets': PROVIDER_PRESETS,
    }


def validate_api_key_format(key: str):
    if key and (not key.isascii() or any(ch.isspace() for ch in key)):
        raise HTTPException(400, 'API Key 格式无效，不能包含中文或空格，请检查后重新粘贴')


def client(s, for_reviewer: bool = False):
    base_url = (s.get('reviewer_base_url') if for_reviewer and s.get('reviewer_base_url') else s.get('base_url')) or ''
    key = (s.get('reviewer_api_key') if for_reviewer and s.get('reviewer_api_key') else s.get('api_key')) or ''
    if not key and is_local_no_key_url(base_url):
        key = 'ollama-local'
    if not key:
        raise HTTPException(400, '请先在设置中填写 API Key，或通过 OpenRouter 登录、连接本机 Ollama')
    validate_api_key_format(key)
    return OpenAI(api_key=key, base_url=base_url or None, timeout=90)


def convo(c, id):
    item = c.execute('SELECT * FROM conversations WHERE id=?', (id,)).fetchone()
    if not item:
        raise HTTPException(404, '会话不存在')
    return dict(item)


class Settings(BaseModel):
    provider: str = ''
    protocol: str = 'responses'
    model: str = 'gpt-4.1-mini'
    fast_model: str = ''
    reviewer_model: str = ''
    reviewer_base_url: str = ''
    reviewer_api_key: str = ''
    base_url: str = ''
    api_key: str = ''
    search: bool = False


class Branch(BaseModel):
    source_message_id: str
    start_offset: int
    end_offset: int
    quote: str
    coordinate_type: str = 'raw'
    branch_kind: str = 'ask'


class MessageIn(BaseModel):
    content: str
    search: bool = False
    reasoning: bool = False
    intent: str = ''
    use_critic: bool = False


class RenameIn(BaseModel):
    title: str


class AnnotateIn(BaseModel):
    note: str = ''


class ApplyPatchIn(BaseModel):
    proposed_text: str
    summary: str = ''


class BranchMemoryIn(BaseModel):
    include_in_main: bool


class OpenRouterExchangeIn(BaseModel):
    code: str
    code_verifier: str = ''


@app.get('/api/settings')
def get_settings(provider: str = ''):
    if provider and provider not in PROVIDER_IDS:
        raise HTTPException(400, '不支持的服务商')
    return public_settings(settings(provider or None))


@app.put('/api/settings')
def put_settings(body: Settings):
    if not body.model.strip():
        raise HTTPException(400, '请输入模型名称')
    if body.protocol not in ('responses', 'chat_completions'):
        raise HTTPException(400, '不支持的协议类型')
    provider = body.provider or infer_provider(body.model_dump())
    if provider not in PROVIDER_IDS:
        raise HTTPException(400, '不支持的服务商')
    prev = settings(provider)
    s = body.model_dump()
    s['api_key'] = body.api_key.strip() or prev.get('api_key', '')
    s['reviewer_api_key'] = body.reviewer_api_key.strip() or prev.get('reviewer_api_key', '')
    validate_api_key_format(s['api_key'])
    validate_api_key_format(s['reviewer_api_key'])
    s['provider'] = provider
    write_profile(provider, s, activate=True)
    return public_settings(s)


@app.delete('/api/settings/api-key')
def delete_key(provider: str = ''):
    if provider and provider not in PROVIDER_IDS:
        raise HTTPException(400, '不支持的服务商')
    s = settings(provider or None)
    s.pop('api_key', None)
    s.pop('reviewer_api_key', None)
    write_profile(s['provider'], s)
    return public_settings(s)


@app.post('/api/settings/test')
def test_settings(body: Settings):
    if body.protocol not in ('responses', 'chat_completions'):
        raise HTTPException(400, '不支持的协议类型')
    provider = body.provider or infer_provider(body.model_dump())
    if provider not in PROVIDER_IDS:
        raise HTTPException(400, '不支持的服务商')
    prev = settings(provider)
    s = body.model_dump()
    s['api_key'] = body.api_key.strip() or prev.get('api_key', '')
    try:
        sdk = client(s)
        if s['protocol'] == 'chat_completions':
            sdk.chat.completions.create(
                model=s['model'],
                messages=[{'role': 'user', 'content': 'Reply OK.'}],
                max_tokens=16,
            )
        else:
            sdk.responses.create(model=s['model'], input='Reply OK.', max_output_tokens=16)
        return {'ok': True}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(400, str(e))


def exchange_openrouter_code(code: str, code_verifier: str) -> str:
    payload = {'code': code}
    if code_verifier:
        payload['code_verifier'] = code_verifier
        payload['code_challenge_method'] = 'S256'
    req = UrlRequest(
        'https://openrouter.ai/api/v1/auth/keys',
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json', 'Accept': 'application/json'},
        method='POST',
    )
    try:
        with urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode('utf-8'))
    except HTTPError as exc:
        detail = exc.read().decode('utf-8', errors='ignore')[:200]
        raise HTTPException(400, f'OpenRouter 授权换取密钥失败：{detail or exc.reason}') from exc
    except URLError as exc:
        raise HTTPException(400, f'无法连接 OpenRouter 授权服务：{exc.reason}') from exc
    key = str(data.get('key') or '').strip()
    if not key:
        raise HTTPException(400, 'OpenRouter 未返回有效密钥，请重试登录')
    return key


@app.post('/api/auth/openrouter/exchange')
def openrouter_oauth_exchange(body: OpenRouterExchangeIn):
    code = body.code.strip()
    if not code:
        raise HTTPException(400, '缺少授权码')
    api_key = exchange_openrouter_code(code, body.code_verifier.strip())
    prev = settings('openrouter')
    prev_model = prev.get('model', '')
    next_model = prev_model if '/' in prev_model else 'openai/gpt-4.1-mini'
    s = {
        **prev,
        'protocol': 'chat_completions',
        'base_url': 'https://openrouter.ai/api/v1',
        'model': next_model,
        'fast_model': prev.get('fast_model', '') if '/' in prev.get('fast_model', '') else 'openai/gpt-4.1-mini',
        'reviewer_model': prev.get('reviewer_model', '') if '/' in prev.get('reviewer_model', '') else 'anthropic/claude-3.7-sonnet',
        'api_key': api_key,
        'search': bool(prev.get('search', False)),
    }
    s['provider'] = 'openrouter'
    write_profile('openrouter', s, activate=True)
    return public_settings(s)


@app.get('/api/conversations')
def list_conversations():
    with db() as c:
        ensure_schema(c)
        return rows(c.execute('SELECT * FROM conversations WHERE parent_id IS NULL ORDER BY created_at DESC, rowid DESC'))


@app.post('/api/conversations')
def create_conversation():
    id = uid()
    with db() as c:
        ensure_schema(c)
        c.execute('INSERT INTO conversations(id,root_id,title,depth) VALUES(?,?,?,0)', (id, id, '新对话'))
        return convo(c, id)


def build_conversation_tree_and_metrics(c: sqlite3.Connection, root_id: str):
    root_messages = rows(c.execute('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid', (root_id,)))
    branch_convos = rows(
        c.execute(
            '''SELECT c.*, a.source_message_id, a.start_offset, a.end_offset, a.quote, a.coordinate_type
               FROM conversations c LEFT JOIN anchors a ON c.anchor_id=a.id
               WHERE c.root_id=? AND c.parent_id IS NOT NULL ORDER BY c.rowid''',
            (root_id,),
        )
    )
    branch_msgs_map: dict[str, list[dict]] = {}
    tree_nodes: list[dict] = []
    for br in branch_convos:
        bmsgs = rows(c.execute('SELECT id,role,content,status FROM messages WHERE conversation_id=? ORDER BY rowid', (br['id'],)))
        branch_msgs_map[br['id']] = bmsgs
        user_qs = [m['content'] for m in bmsgs if m['role'] == 'user' and m['content'].strip()]
        asst_as = [m['content'] for m in bmsgs if m['role'] == 'assistant' and m['content'].strip()]
        latest_clean = re.sub(r'[#*`>\n]+', ' ', asst_as[-1]).strip()[:90] if asst_as else ''
        tree_nodes.append({
            'id': br['id'],
            'parent_id': br['parent_id'],
            'root_id': br['root_id'],
            'depth': int(br.get('depth') or 1),
            'title': br['title'],
            'branch_kind': br.get('branch_kind') or 'ask',
            'source_message_id': br.get('source_message_id'),
            'start_offset': br.get('start_offset', 0),
            'end_offset': br.get('end_offset', 0),
            'quote': br.get('quote') or '',
            'coordinate_type': br.get('coordinate_type') or 'rendered',
            'resolution_state': br.get('resolution_state') or 'open',
            'resolution_note': br.get('resolution_note') or '',
            'include_in_main': bool(br.get('include_in_main')) or (br.get('resolution_state') == 'merged'),
            'first_question': (user_qs[0][:64] if user_qs else ''),
            'latest_answer_preview': latest_clean,
            'message_count': len(bmsgs),
        })

    metrics = compute_harness_metrics(root_messages, branch_convos, branch_msgs_map)
    return tree_nodes, metrics


def build_ancestors(c: sqlite3.Connection, item: dict) -> list[dict]:
    chain: list[dict] = []
    cur = item
    guard = 0
    while cur and guard < 12:
        guard += 1
        quote = ''
        if cur.get('anchor_id'):
            anc = c.execute('SELECT quote FROM anchors WHERE id=?', (cur['anchor_id'],)).fetchone()
            if anc:
                quote = anc['quote']
        first_q_row = c.execute(
            "SELECT content FROM messages WHERE conversation_id=? AND role='user' ORDER BY rowid LIMIT 1",
            (cur['id'],),
        ).fetchone()
        label = (first_q_row['content'][:28] if first_q_row and first_q_row['content'].strip() else cur['title'])
        chain.append({
            'id': cur['id'],
            'parent_id': cur['parent_id'],
            'depth': int(cur.get('depth') or 0),
            'title': cur['title'],
            'label': '主对话' if not cur['parent_id'] else label,
            'quote': quote,
        })
        if not cur['parent_id']:
            break
        parent_row = c.execute('SELECT * FROM conversations WHERE id=?', (cur['parent_id'],)).fetchone()
        cur = dict(parent_row) if parent_row else None
    chain.reverse()
    return chain


@app.get('/api/conversations/{id}')
def get_conversation(id: str):
    with db() as c:
        ensure_schema(c)
        item = convo(c, id)
        item['messages'] = rows(c.execute('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid', (id,)))
        for message in item['messages']:
            message['images'] = rows(
                c.execute('SELECT id,filename,media_type FROM message_images WHERE message_id=? ORDER BY rowid', (message['id'],))
            )
            message['revisions'] = rows(
                c.execute(
                    'SELECT id,branch_id,old_quote,new_text,summary,created_at FROM message_revisions WHERE message_id=? AND undone=0 ORDER BY rowid DESC',
                    (message['id'],),
                )
            )
        item['branches'] = rows(
            c.execute(
                '''SELECT c.id,c.parent_id,c.depth,c.resolution_state,c.resolution_note,c.branch_kind,a.*
                   FROM conversations c JOIN anchors a ON c.anchor_id=a.id
                   WHERE c.parent_id=? ORDER BY c.rowid''',
                (id,),
            )
        )
        docs = rows(
            c.execute(
                '''SELECT d.*, COALESCE(dm.doc_type, 'pdf') AS doc_type
                   FROM documents d LEFT JOIN document_meta dm ON dm.document_id=d.id
                   WHERE d.root_id=? ORDER BY d.rowid''',
                (item['root_id'],),
            )
        )
        item['documents'] = docs
        item['ancestors'] = build_ancestors(c, item)
        tree_nodes, metrics = build_conversation_tree_and_metrics(c, item['root_id'])
        item['tree'] = tree_nodes
        item['harness_metrics'] = metrics
        return item


@app.patch('/api/conversations/{id}')
def rename_conversation(id: str, body: RenameIn):
    title = ' '.join(body.title.split())
    if not title or len(title) > 80:
        raise HTTPException(400, '标题长度须为 1 至 80 个字符')
    with db() as c:
        ensure_schema(c)
        item = convo(c, id)
        if item['parent_id']:
            raise HTTPException(400, '只能重命名主会话')
        c.execute("UPDATE conversations SET title=?, title_status='ready' WHERE id=?", (title, id))
        return convo(c, id)


def generate_title(sdk, model, conversation_id, question, protocol='responses'):
    try:
        if protocol == 'chat_completions':
            res = sdk.chat.completions.create(
                model=model,
                messages=[{
                    'role': 'user',
                    'content': '请根据以下用户的第一条消息拟一个简洁的会话标题。只输出标题，不加引号和解释，尽量不超过15个汉字。\n\n用户消息：\n' + question[:4000],
                }],
                max_tokens=64,
                timeout=20,
            )
            raw_t = (res.choices[0].message.content or '') if res.choices else ''
            title = ' '.join(raw_t.split()).strip(' "\'“”‘’《》#')[:40].strip()
        else:
            kwargs = {
                'model': model,
                'input': '请根据以下用户的第一条消息拟一个简洁的会话标题。只输出标题，不加引号和解释，尽量不超过15个汉字。\n\n用户消息：\n' + question[:4000],
                'max_output_tokens': 128,
                'timeout': 20,
            }
            if model.lower().startswith('deepseek-'):
                kwargs['reasoning'] = {'effort': 'none'}
            result = sdk.responses.create(**kwargs)
            title = ' '.join((getattr(result, 'output_text', '') or '').split()).strip(' "\'“”‘’《》#')[:40].strip()
        with db() as c:
            if title:
                c.execute("UPDATE conversations SET title=?, title_status='ready' WHERE id=? AND title_status='pending'", (title, conversation_id))
            else:
                c.execute("UPDATE conversations SET title_status='ready' WHERE id=? AND title_status='pending'", (conversation_id,))
    except Exception:
        with db() as c:
            c.execute("UPDATE conversations SET title_status='ready' WHERE id=? AND title_status='pending'", (conversation_id,))


def start_title_generation(sdk, model, conversation_id, question, protocol='responses'):
    threading.Thread(target=generate_title, args=(sdk, model, conversation_id, question, protocol), daemon=True).start()


@app.delete('/api/conversations/{id}')
def delete_conversation(id: str):
    with db() as c:
        ensure_schema(c)
        root = convo(c, id)
        if root['parent_id']:
            raise HTTPException(400, '只能删除主会话')
        c.execute('DELETE FROM chunk_meta WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id IN (SELECT id FROM documents WHERE root_id=?))', (id,))
        c.execute('DELETE FROM chunks WHERE document_id IN (SELECT id FROM documents WHERE root_id=?)', (id,))
        c.execute('DELETE FROM document_meta WHERE document_id IN (SELECT id FROM documents WHERE root_id=?)', (id,))
        c.execute('DELETE FROM documents WHERE root_id=?', (id,))
        c.execute('DELETE FROM anchors WHERE id IN (SELECT anchor_id FROM conversations WHERE root_id=?)', (id,))
        c.execute('DELETE FROM message_revisions WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE root_id=?))', (id,))
        c.execute('DELETE FROM message_images WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE root_id=?))', (id,))
        c.execute('DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE root_id=?)', (id,))
        c.execute('DELETE FROM conversations WHERE root_id=?', (id,))
    return {'ok': True}


@app.delete('/api/branches/{branch_id}')
def delete_branch(branch_id: str):
    with db() as c:
        br = convo(c, branch_id)
        if not br['parent_id']:
            raise HTTPException(400, '不能通过此接口删除主对话')
        ids = [r['id'] for r in c.execute(
            """WITH RECURSIVE subtree(id) AS (
                SELECT id FROM conversations WHERE id=?
                UNION ALL SELECT c.id FROM conversations c JOIN subtree s ON c.parent_id=s.id
            ) SELECT id FROM subtree""", (branch_id,))]
        placeholders = ','.join('?' for _ in ids)
        c.execute(f'UPDATE message_revisions SET branch_id=NULL WHERE branch_id IN ({placeholders})', ids)
        c.execute(f'DELETE FROM message_revisions WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN ({placeholders}))', ids)
        c.execute(f'DELETE FROM message_images WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN ({placeholders}))', ids)
        c.execute(f'DELETE FROM anchors WHERE id IN (SELECT anchor_id FROM conversations WHERE id IN ({placeholders}))', ids)
        c.execute(f'DELETE FROM messages WHERE conversation_id IN ({placeholders})', ids)
        c.execute(f'DELETE FROM conversations WHERE id IN ({placeholders})', ids)
    return {'ok': True, 'deleted_ids': ids}


@app.get('/api/messages/{message_id}/images/{image_id}')
def message_image(message_id: str, image_id: str):
    with db() as c:
        image = c.execute('SELECT media_type,data FROM message_images WHERE id=? AND message_id=?', (image_id, message_id)).fetchone()
        if not image:
            raise HTTPException(404, '图片不存在')
        return Response(content=image['data'], media_type=image['media_type'], headers={'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600'})


@app.post('/api/conversations/{id}/branches')
def branch(id: str, body: Branch):
    with db() as c:
        ensure_schema(c)
        parent = convo(c, id)
        parent_depth = int(parent.get('depth') or (1 if parent.get('parent_id') else 0))
        if parent_depth >= 5:
            raise HTTPException(400, '当前文内问答层级已达上限（5 层），请返回上级继续提问')
        m = c.execute('SELECT * FROM messages WHERE id=? AND conversation_id=?', (body.source_message_id, id)).fetchone()
        if not m or m['role'] != 'assistant' or m['status'] != 'complete':
            raise HTTPException(400, '请选择已完成的模型回复')
        if body.coordinate_type not in ('raw', 'rendered') or body.start_offset < 0 or body.end_offset <= body.start_offset or not body.quote.strip() or len(body.quote) > 10000:
            raise HTTPException(400, '选区无效')
        if body.coordinate_type == 'raw':
            raw = m['content'].encode('utf-16-le')
            try:
                selected = raw[body.start_offset * 2:body.end_offset * 2].decode('utf-16-le')
            except UnicodeDecodeError:
                raise HTTPException(400, '选区无效')
            if selected != body.quote:
                raise HTTPException(400, '选区已失效，请重新选择')
        aid, cid = uid(), uid()
        next_depth = parent_depth + 1
        kind = body.branch_kind if body.branch_kind in ('ask', 'critic', 'formula', 'code_bug') else 'ask'
        title = '文内问答' if kind == 'ask' else '内容复核' if kind == 'critic' else '细节拆解'
        c.execute(
            'INSERT INTO anchors(id,source_message_id,start_offset,end_offset,quote,coordinate_type) VALUES(?,?,?,?,?,?)',
            (aid, body.source_message_id, body.start_offset, body.end_offset, body.quote, body.coordinate_type),
        )
        c.execute(
            'INSERT INTO conversations(id,root_id,parent_id,anchor_id,title,depth,branch_kind) VALUES(?,?,?,?,?,?,?)',
            (cid, parent['root_id'], id, aid, title, next_depth, kind),
        )
        return {'id': cid, 'depth': next_depth}


@app.get('/api/conversations/{id}/navigation')
def navigation(id: str):
    with db() as c:
        ensure_schema(c)
        root = convo(c, id)['root_id']
        return rows(
            c.execute(
                '''SELECT m.id,CASE WHEN trim(m.content)='' THEN '[图片]' ELSE m.content END AS content,
                          m.conversation_id,c.parent_id,c.depth,c.resolution_state,a.source_message_id
                   FROM messages m JOIN conversations c ON c.id=m.conversation_id LEFT JOIN anchors a ON a.id=c.anchor_id
                   WHERE c.root_id=? AND m.role='user' ORDER BY m.rowid''',
                (root,),
            )
        )


async def parse_document(file: UploadFile):
    if not file.filename:
        raise HTTPException(400, '缺少文件名')
    content = await file.read()
    try:
        return parse_document_bytes(file.filename, content)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


async def parse_images(files: list[UploadFile]):
    if len(files) > 4:
        raise HTTPException(400, '每条消息最多上传 4 张图片')
    result = []
    for file in files:
        data = await file.read(4 * 1024 * 1024 + 1)
        if len(data) > 4 * 1024 * 1024:
            raise HTTPException(400, '每张图片不能超过 4 MB')
        if data.startswith(b'\x89PNG\r\n\x1a\n'):
            media, kind = 'image/png', 'png'
        elif data.startswith(b'\xff\xd8\xff'):
            media, kind = 'image/jpeg', 'jpeg'
        elif data.startswith((b'GIF87a', b'GIF89a')):
            media, kind = 'image/gif', 'gif'
        elif data.startswith(b'RIFF') and data[8:12] == b'WEBP':
            media, kind = 'image/webp', 'webp'
        else:
            raise HTTPException(400, '仅支持有效的 PNG、JPEG、GIF 和 WebP 图片')
        try:
            if kind == 'webp':
                if len(data) < 30 or int.from_bytes(data[4:8], 'little') + 8 > len(data):
                    raise ValueError('invalid webp')
                chunk = data[12:16]
                if chunk == b'VP8X':
                    width = 1 + int.from_bytes(data[24:27], 'little')
                    height = 1 + int.from_bytes(data[27:30], 'little')
                elif chunk == b'VP8L' and data[20] == 0x2f:
                    bits = int.from_bytes(data[21:25], 'little')
                    width = 1 + (bits & 0x3fff)
                    height = 1 + ((bits >> 14) & 0x3fff)
                elif chunk == b'VP8 ' and data[23:26] == b'\x9d\x01\x2a':
                    width = int.from_bytes(data[26:28], 'little') & 0x3fff
                    height = int.from_bytes(data[28:30], 'little') & 0x3fff
                else:
                    raise ValueError('invalid webp header')
            else:
                image = fitz.open(stream=data, filetype=kind)
                try:
                    if image.page_count < 1:
                        raise ValueError('empty image')
                    width, height = image[0].rect.width, image[0].rect.height
                finally:
                    image.close()
            if not (0 < width <= 8192 and 0 < height <= 8192):
                raise ValueError('invalid dimensions')
        except Exception:
            raise HTTPException(400, '图片损坏或尺寸过大')
        result.append({'id': uid(), 'filename': (file.filename or 'image')[:200], 'media_type': media, 'data': data})
    return result


def supports_images(model: str, protocol: str = 'responses'):
    low = model.lower().strip()
    if low in ('deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'):
        return True
    if re.search(r'(^|/)glm-(?:5\.4(?:$|[-:])|5\.3-flash(?:$|[-:])|5v(?:$|[-:])|4\.(?:1|5|6)v(?:$|[-:])|4v(?:$|[-:]))', low):
        return True
    if re.search(r'(^|/)qwen(?:4|3\.[5-9])(?:-|$)', low):
        return True
    if any(v in low for v in ('gpt-4o', 'gpt-4.1', 'gpt-5', 'vl', 'vision', 'claude-3', 'claude-4', 'gemini')):
        return True
    return False


def glm_thinking_options(model: str, requested: bool):
    name = model.lower().rsplit('/', 1)[-1]
    match = re.match(r'^glm-(\d+)(?:\.(\d+))?', name)
    if not match or (int(match.group(1)), int(match.group(2) or 0)) < (4, 5):
        return None
    forced = bool(re.match(r'^glm-(?:5\.4(?:$|-)|5\.3(?:$|-))', name))
    return {'type': 'enabled' if requested or forced else 'disabled', 'clear_thinking': True}


def qwen_supports_thinking(model: str):
    name = model.lower().rsplit('/', 1)[-1]
    if name.startswith(('qwen-plus-character', 'qwen-flash-character')):
        return False
    if re.match(r'^qwen-(?:plus|flash)(?:$|-latest$)', name):
        return True
    if re.match(r'^qwen-(?:plus|flash)-\d{4}-\d{2}-\d{2}$', name):
        date = name[-10:]
        return date >= ('2025-04-28' if name.startswith('qwen-plus-') else '2025-07-28')
    return bool(re.match(r'^qwen(?:4|3(?:\.[5-9])?)(?:-|$)', name))


def save_document(c, root_id, document):
    ensure_schema(c)
    id = uid()
    doc_type = document.get('doc_type', 'pdf')
    c.execute('INSERT INTO documents VALUES(?,?,?,?)', (id, root_id, document['filename'], 'ready'))
    c.execute('INSERT OR REPLACE INTO document_meta(document_id,doc_type) VALUES(?,?)', (id, doc_type))
    slices = document.get('slices')
    if slices is None:
        slices = [(p, f'第{p}页', t) for p, t in document.get('pages', [])]
    for page_num, locator, text in slices:
        for start in range(0, max(1, len(text)), 1500):
            piece = text[start:start + 1500]
            cid = uid()
            c.execute('INSERT INTO chunks VALUES(?,?,?,?)', (cid, id, page_num, piece))
            c.execute('INSERT OR REPLACE INTO chunk_meta(chunk_id,locator) VALUES(?,?)', (cid, locator))
    return {'id': id, 'filename': document['filename'], 'status': 'ready', 'doc_type': doc_type}


@app.post('/api/documents')
async def upload_document(root_id: str = Form(...), file: UploadFile = File(...)):
    document = await parse_document(file)
    with db() as c:
        ensure_schema(c)
        root = convo(c, root_id)
        if root['parent_id']:
            raise HTTPException(400, '文档必须关联主会话')
        return save_document(c, root_id, document)


@app.delete('/api/documents/{doc_id}')
def delete_document(doc_id: str):
    with db() as c:
        doc = c.execute('SELECT id FROM documents WHERE id=?', (doc_id,)).fetchone()
        if not doc:
            raise HTTPException(404, '文档不存在')
        c.execute('DELETE FROM chunk_meta WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id=?)', (doc_id,))
        c.execute('DELETE FROM chunks WHERE document_id=?', (doc_id,))
        c.execute('DELETE FROM document_meta WHERE document_id=?', (doc_id,))
        c.execute('DELETE FROM documents WHERE id=?', (doc_id,))
    return {'ok': True}


@app.get('/api/documents/{doc_id}/slices')
def get_document_slices(doc_id: str):
    with db() as c:
        ensure_schema(c)
        doc = c.execute(
            '''SELECT d.*, COALESCE(dm.doc_type,'pdf') AS doc_type
               FROM documents d LEFT JOIN document_meta dm ON dm.document_id=d.id
               WHERE d.id=?''',
            (doc_id,),
        ).fetchone()
        if not doc:
            raise HTTPException(404, '文档不存在')
        slices = rows(
            c.execute(
                '''SELECT ch.id, ch.page, ch.text, COALESCE(cm.locator, '第' || ch.page || '页') AS locator
                   FROM chunks ch LEFT JOIN chunk_meta cm ON cm.chunk_id=ch.id
                   WHERE ch.document_id=? ORDER BY ch.rowid''',
                (doc_id,),
            )
        )
        return {'document': dict(doc), 'slices': slices}


def document_context_with_meta(c, root_id, question):
    ensure_schema(c)
    chunks = rows(
        c.execute(
            '''SELECT ch.id, d.filename, ch.document_id, ch.page, ch.text,
                      COALESCE(cm.locator, '第' || ch.page || '页') AS locator
               FROM chunks ch
               JOIN documents d ON d.id=ch.document_id
               LEFT JOIN chunk_meta cm ON cm.chunk_id=ch.id
               WHERE d.root_id=? AND trim(ch.text)<>'' ORDER BY d.rowid, ch.rowid''',
            (root_id,),
        )
    )
    return retrieve_chunks_hybrid(chunks, question, budget=30000)


def document_context(c, root_id, question):
    prompt, _ = document_context_with_meta(c, root_id, question)
    return prompt


def build_context(c, conversation, question, model='deepseek-flash', protocol='responses', is_critic=False):
    ensure_schema(c)
    messages = []

    if is_critic:
        messages.append({
            'role': 'system',
            'content': '请以独立、审慎的视角复核用户框选的回复片段，检查是否存在隐含前提遗漏、边界或并发漏洞、推导不严谨之处，并给出清晰的改进建议。',
        })

    if conversation['parent_id']:
        # Collect ancestor chain from root down to immediate parent
        ancestors = []
        cur = conversation
        guard = 0
        while cur and cur.get('parent_id') and guard < 10:
            guard += 1
            anc = c.execute('SELECT * FROM anchors WHERE id=?', (cur['anchor_id'],)).fetchone()
            parent = c.execute('SELECT * FROM conversations WHERE id=?', (cur['parent_id'],)).fetchone()
            ancestors.append((cur, dict(anc) if anc else None, dict(parent) if parent else None))
            cur = dict(parent) if parent else None
        ancestors.reverse()

        # For multi-level branches (depth >= 2), compress older ancestor levels above immediate parent
        if len(ancestors) > 1:
            root_parent = ancestors[0][2]
            first_anchor = ancestors[0][1]
            if root_parent and first_anchor:
                src = c.execute('SELECT rowid,* FROM messages WHERE id=?', (first_anchor['source_message_id'],)).fetchone()
                if src:
                    root_hist = rows(
                        c.execute(
                            'SELECT id,role,content FROM messages WHERE conversation_id=? AND rowid<=? AND status=? ORDER BY rowid',
                            (root_parent['id'], src['rowid'], 'complete'),
                        )
                    )
                    messages.extend(root_hist[-4:])
            summaries = []
            for idx, (br_conv, br_anc, _) in enumerate(ancestors[:-1], start=1):
                bmsgs = rows(
                    c.execute(
                        'SELECT role,content FROM messages WHERE conversation_id=? AND status=? ORDER BY rowid',
                        (br_conv['id'], 'complete'),
                    )
                )
                summaries.append(compress_branch_turn_summary(bmsgs, br_anc['quote'] if br_anc else '', idx))
            if summaries:
                messages.append({'role': 'system', 'content': '上层对话脉络摘要：\n' + '\n'.join(summaries)})

            # Immediate parent context
            _, last_anc, last_parent = ancestors[-1]
            if last_parent and last_anc:
                src = c.execute('SELECT rowid,* FROM messages WHERE id=?', (last_anc['source_message_id'],)).fetchone()
                if src:
                    p_hist = rows(
                        c.execute(
                            'SELECT id,role,content FROM messages WHERE conversation_id=? AND rowid<=? AND status=? ORDER BY rowid',
                            (last_parent['id'], src['rowid'], 'complete'),
                        )
                    )
                    messages.extend(p_hist[-2:])
                messages.append({'role': 'user', 'content': '我想继续针对上一级回复中的这段文字提问：\n' + last_anc['quote']})
        else:
            anchor = c.execute('SELECT * FROM anchors WHERE id=?', (conversation['anchor_id'],)).fetchone()
            source = c.execute('SELECT rowid,* FROM messages WHERE id=?', (anchor['source_message_id'],)).fetchone()
            history = rows(
                c.execute(
                    'SELECT id,role,content FROM messages WHERE conversation_id=? AND rowid<=? AND status=? ORDER BY rowid',
                    (conversation['parent_id'], source['rowid'], 'complete'),
                )
            )
            messages.extend(history)
            messages.append({'role': 'user', 'content': '我想针对上一条回复中的这段文字提问：\n' + anchor['quote']})
    else:
        # Inject concise summaries from merged branches OR branches explicitly opted into main-thread memory
        memory_rows = rows(
            c.execute(
                """SELECT id, resolution_state, resolution_note, include_in_main
                   FROM conversations
                   WHERE root_id=? AND parent_id IS NOT NULL
                     AND (resolution_state='merged' OR include_in_main=1)
                   ORDER BY rowid""",
                (conversation['root_id'],),
            )
        )
        memory_notes: list[str] = []
        for r in memory_rows[-10:]:
            note = (r.get('resolution_note') or '').strip()
            if not note:
                bmsgs = rows(c.execute('SELECT role,content FROM messages WHERE conversation_id=? AND status=? ORDER BY rowid', (r['id'], 'complete')))
                note = summarize_branch_fallback('', bmsgs)['annotation']
            if note:
                memory_notes.append(f"- {note}")
        if memory_notes:
            messages.append({
                'role': 'system',
                'content': '以下为已纳入主对话参考的文内问答结论（后续回答请保持一致）：\n' + '\n'.join(memory_notes),
            })

    history = rows(
        c.execute(
            'SELECT id,role,content FROM messages WHERE conversation_id=? AND status=? ORDER BY rowid',
            (conversation['id'], 'complete'),
        )
    )
    messages.extend(history)
    document, _ = document_context_with_meta(c, conversation['root_id'], question)
    history_budget = max(10000, 50000 - len(document))
    total = 0
    kept = []
    truncated = False
    for m in reversed(messages):
        if total + len(m['content']) > history_budget:
            remaining = history_budget - total
            if remaining > 0:
                kept.append({**m, 'content': m['content'][-remaining:]})
            truncated = True
            break
        kept.append(m)
        total += len(m['content'])
    result = list(reversed(kept))
    if document:
        result.insert(0, {'role': 'system', 'content': document})

    image_bytes = 0
    for message in reversed(result):
        message_id = message.pop('id', None)
        if not message_id or message['role'] != 'user':
            continue
        images = rows(c.execute('SELECT media_type,data FROM message_images WHERE message_id=? ORDER BY rowid', (message_id,)))
        selected = []
        for image in images:
            if supports_images(model, protocol) and image_bytes + len(image['data']) <= 16 * 1024 * 1024:
                image_bytes += len(image['data'])
                selected.append(image)
            else:
                truncated = True
        if selected:
            message['content'] = [{'type': 'input_text', 'text': message['content'] or '请描述并分析这些图片。'}] + [
                {
                    'type': 'input_image',
                    'image_url': 'data:' + image['media_type'] + ';base64,' + base64.b64encode(image['data']).decode('ascii'),
                    'detail': 'auto',
                }
                for image in selected
            ]
        elif images:
            message['content'] = (message['content'] or '用户发送了图片。') + '（该图片未包含在当前请求中。）'
    return result, truncated


def pick_active_model(s: dict, is_branch: bool, use_critic: bool) -> str:
    base_model = s.get('model', 'gpt-4.1-mini').strip()
    if use_critic and s.get('reviewer_model', '').strip():
        return s['reviewer_model'].strip()
    if is_branch and s.get('fast_model', '').strip():
        return s['fast_model'].strip()
    return base_model


def send_message_impl(id: str, body: MessageIn, draft_documents=None, images=None):
    images = images or []
    if not body.content.strip() and not images:
        raise HTTPException(400, '请输入问题或添加图片')
    s = settings()
    protocol = s.get('protocol', 'responses')
    sdk = client(s, for_reviewer=body.use_critic)
    with db() as c:
        ensure_schema(c)
        if draft_documents is not None:
            c.execute('INSERT INTO conversations(id,root_id,title,depth) VALUES(?,?,?,0)', (id, id, '新对话'))
            for document in draft_documents:
                save_document(c, id, document)
        conversation = convo(c, id)
        is_branch = bool(conversation['parent_id'])
        is_critic = body.use_critic or conversation.get('branch_kind') == 'critic' or body.intent == 'critic'
        active_model = pick_active_model(s, is_branch, is_critic)
        if images and not supports_images(active_model, protocol):
            raise HTTPException(400, '当前模型不支持图片，请在设置中选择支持视觉输入的模型')

        mid, aid = uid(), uid()
        is_first = not is_branch and not c.execute("SELECT 1 FROM messages WHERE conversation_id=? AND role='user' LIMIT 1", (id,)).fetchone()
        c.execute('INSERT INTO messages(id,conversation_id,role,content) VALUES(?,?,?,?)', (mid, id, 'user', body.content.strip()))
        for image in images:
            c.execute('INSERT INTO message_images VALUES(?,?,?,?,?)', (image['id'], mid, image['filename'], image['media_type'], image['data']))
        if is_first and conversation['title'] == '新对话':
            c.execute(
                "UPDATE conversations SET title=?,title_status='pending' WHERE id=?",
                ((' '.join(body.content.split())[:30] or '图片内容解析'), id),
            )
        else:
            is_first = False

        _, doc_meta = document_context_with_meta(c, conversation['root_id'], body.content)
        context, truncated = build_context(c, conversation, body.content, active_model, protocol, is_critic=is_critic)
        anchor_quote = ''
        if conversation.get('anchor_id'):
            anc_row = c.execute('SELECT quote FROM anchors WHERE id=?', (conversation['anchor_id'],)).fetchone()
            if anc_row:
                anchor_quote = anc_row['quote']
        depth = int(conversation.get('depth') or (1 if is_branch else 0))

        c.execute(
            'INSERT INTO messages(id,conversation_id,role,content,status,reasoning_requested,model_used,retrieval_meta) VALUES(?,?,?,?,?,?,?,?)',
            (aid, id, 'assistant', '', 'generating', int(body.reasoning), active_model, json.dumps(doc_meta, ensure_ascii=False)),
        )

    if is_first:
        start_title_generation(sdk, s.get('model', 'gpt-4.1-mini'), id, body.content.strip() or '图片内容解析', protocol=protocol)

    def generate():
        text = ''
        reasoning = ''
        reasoning_kind = 'summary'
        status = 'complete'
        sources = []
        tool_events = {}
        phase = 'reasoning' if body.reasoning else 'body'

        def update_tool(event, done=False):
            item = field(event, 'item') or {}
            key = str(field(event, 'output_index', field(event, 'item_id', field(item, 'id', 'web'))))
            action = field(item, 'action') or {}
            action_type = field(action, 'type', '')
            prev = tool_events.get(key, {})
            kind = 'read' if action_type in ('open_page', 'find_in_page') or field(item, 'kind') == 'read_link' else prev.get('kind', 'search')
            current = {'id': key, 'area': prev.get('area', phase), 'kind': kind, 'status': 'running'}
            if done:
                current['status'] = 'failed' if field(item, 'status') == 'failed' else 'complete'
                found = field(action, 'sources', field(item, 'sources'))
                if isinstance(found, list):
                    current['count'] = len(found)
            tool_events[key] = current
            return 'data: ' + json.dumps({'type': 'tool_event', 'event': current}, ensure_ascii=False) + '\n\n'

        try:
            yield 'data: ' + json.dumps({'type': 'start', 'conversation_id': id, 'user_id': mid, 'assistant_id': aid, 'model_used': active_model, 'protocol': protocol}, ensure_ascii=False) + '\n\n'
            if doc_meta.get('matched'):
                yield 'data: ' + json.dumps({'type': 'retrieval', 'meta': doc_meta}, ensure_ascii=False) + '\n\n'
            if truncated:
                yield 'data: ' + json.dumps({'type': 'notice', 'message': '部分较早的对话或图片未包含在本次请求中。'}, ensure_ascii=False) + '\n\n'

            if protocol == 'chat_completions':
                chat_msgs = flatten_input_for_chat_completions(context)
                glm = s.get('provider') == 'glm' and active_model.lower().rsplit('/', 1)[-1].startswith('glm-')
                qwen = s.get('provider') == 'qwen' and active_model.lower().rsplit('/', 1)[-1].startswith('qwen')
                kwargs = {'model': active_model, 'messages': chat_msgs, 'stream': True}
                extra = {}
                if glm:
                    thinking = glm_thinking_options(active_model, body.reasoning)
                    if thinking:
                        extra['thinking'] = thinking
                    if body.search:
                        extra['tools'] = [{'type': 'web_search', 'web_search': {'enable': True, 'search_engine': 'search_std', 'search_result': True}}]
                    if thinking and thinking['type'] == 'enabled' and not body.reasoning:
                        yield 'data: ' + json.dumps({'type': 'notice', 'message': '当前 GLM 模型始终启用思考；按钮关闭时不显示思考内容。'}, ensure_ascii=False) + '\n\n'
                if qwen:
                    if qwen_supports_thinking(active_model):
                        extra['enable_thinking'] = body.reasoning
                    elif body.reasoning:
                        yield 'data: ' + json.dumps({'type': 'notice', 'message': '当前 Qwen 模型未配置思考模式支持，请选择支持思考的模型。'}, ensure_ascii=False) + '\n\n'
                    if body.search:
                        extra['enable_search'] = True
                        extra['include_tool_usage'] = True
                        kwargs['stream_options'] = {'include_usage': True}
                if extra:
                    kwargs['extra_body'] = extra
                stream = sdk.chat.completions.create(**kwargs)
                for chunk in stream:
                    if qwen and body.search:
                        usage = field(chunk, 'usage') or {}
                        search_usage = field(field(usage, 'x_tools') or {}, 'search') or {}
                        search_count = field(search_usage, 'count', 0)
                        if isinstance(search_count, (int, float)) and search_count > 0:
                            event = {'id': 'qwen-web-search', 'area': 'body', 'kind': 'search', 'status': 'complete'}
                            tool_events[event['id']] = event
                            yield 'data: ' + json.dumps({'type': 'tool_event', 'event': event}, ensure_ascii=False) + '\n\n'
                    if glm and body.search:
                        results = field(chunk, 'web_search') or []
                        if isinstance(results, list) and results:
                            for result in results:
                                add_citation(sources, {'url': field(result, 'link') or field(result, 'url')})
                            event = {'id': 'glm-web-search', 'area': 'body', 'kind': 'search', 'status': 'complete', 'count': len(results)}
                            tool_events[event['id']] = event
                            yield 'data: ' + json.dumps({'type': 'tool_event', 'event': event}, ensure_ascii=False) + '\n\n'
                    if not getattr(chunk, 'choices', None):
                        continue
                    delta = chunk.choices[0].delta
                    r_piece = getattr(delta, 'reasoning_content', None)
                    if r_piece and (body.reasoning or not (glm or qwen)):
                        reasoning_kind = 'content'
                        reasoning += r_piece
                        yield 'data: ' + json.dumps({'type': 'reasoning', 'text': r_piece, 'kind': 'content'}, ensure_ascii=False) + '\n\n'
                    c_piece = getattr(delta, 'content', None)
                    if c_piece:
                        text += c_piece
                        if not body.reasoning:
                            yield 'data: ' + json.dumps({'type': 'delta', 'text': c_piece}, ensure_ascii=False) + '\n\n'
                if body.reasoning and text:
                    for start in range(0, len(text), 96):
                        yield 'data: ' + json.dumps({'type': 'delta', 'text': text[start:start + 96]}, ensure_ascii=False) + '\n\n'
                        time.sleep(0.01)
                if glm and sources:
                    citation_text = '\n\n参考来源：\n' + '\n'.join(f'- <{url}>' for url in sources)
                    text += citation_text
                    yield 'data: ' + json.dumps({'type': 'delta', 'text': citation_text}, ensure_ascii=False) + '\n\n'

            else:
                kwargs = {'model': active_model, 'input': context, 'stream': True}
                is_deepseek = active_model.lower().startswith('deepseek-')
                if body.search:
                    kwargs['tools'] = [{'type': 'deepseek_web_search'}, {'type': 'deepseek_read_url'}] if is_deepseek else [{'type': 'web_search'}]
                if is_deepseek:
                    kwargs['reasoning'] = {'effort': 'high' if body.reasoning else 'none'}
                elif body.reasoning:
                    kwargs['reasoning'] = {'effort': 'medium', 'summary': 'auto'}
                response = None
                with sdk.responses.create(**kwargs) as stream:
                    for event in stream:
                        if event.type == 'response.output_text.delta':
                            phase = 'body'
                            text += event.delta
                            if not body.reasoning:
                                yield 'data: ' + json.dumps({'type': 'delta', 'text': event.delta}, ensure_ascii=False) + '\n\n'
                        elif event.type in ('response.reasoning_summary_text.delta', 'response.reasoning_text.delta'):
                            phase = 'reasoning'
                            reasoning_kind = 'content' if event.type == 'response.reasoning_text.delta' else 'summary'
                            reasoning += event.delta
                            yield 'data: ' + json.dumps({'type': 'reasoning', 'text': event.delta, 'kind': reasoning_kind}, ensure_ascii=False) + '\n\n'
                        elif event.type == 'response.reasoning_summary_part.added' and reasoning:
                            reasoning += '\n\n'
                            yield 'data: ' + json.dumps({'type': 'reasoning', 'text': '\n\n', 'kind': reasoning_kind}, ensure_ascii=False) + '\n\n'
                        elif event.type == 'response.output_item.added' and field(field(event, 'item'), 'type') == 'web_search_call':
                            yield update_tool(event)
                        elif event.type in ('response.web_search_call.in_progress', 'response.web_search_call.searching'):
                            yield update_tool(event)
                        elif event.type == 'response.web_search_call.completed':
                            yield update_tool(event, done=True)
                        elif event.type == 'response.output_item.done' and field(field(event, 'item'), 'type') == 'web_search_call':
                            yield update_tool(event, done=True)
                        elif event.type == 'response.output_text.annotation.added':
                            add_citation(sources, field(event, 'annotation'))
                        elif event.type in ('response.completed', 'response.incomplete'):
                            response = event.response
                        elif event.type in ('response.failed', 'error'):
                            raise RuntimeError(str(getattr(event, 'error', None) or getattr(getattr(event, 'response', None), 'error', None) or '模型生成失败'))
                    for item in getattr(response, 'output', []) or []:
                        if getattr(item, 'type', '') == 'reasoning' and not reasoning:
                            parts = getattr(item, 'content', None) or getattr(item, 'summary', None) or []
                            reasoning = '\n\n'.join(getattr(part, 'text', '') for part in parts if getattr(part, 'text', None))
                            if reasoning:
                                reasoning_kind = 'content' if getattr(item, 'content', None) else 'summary'
                                yield 'data: ' + json.dumps({'type': 'reasoning', 'text': reasoning, 'kind': reasoning_kind}, ensure_ascii=False) + '\n\n'
                        for part in getattr(item, 'content', []) or []:
                            for a in getattr(part, 'annotations', []) or []:
                                add_citation(sources, a)
                    for activity in tool_events.values():
                        if activity['status'] == 'running':
                            activity['status'] = 'interrupted'
                            yield 'data: ' + json.dumps({'type': 'tool_event', 'event': activity}, ensure_ascii=False) + '\n\n'
                    if body.reasoning:
                        for start in range(0, len(text), 96):
                            yield 'data: ' + json.dumps({'type': 'delta', 'text': text[start:start + 96]}, ensure_ascii=False) + '\n\n'
                            time.sleep(0.01)
                    if sources:
                        citation_text = '\n\n参考来源：\n' + '\n'.join(f'- <{url}>' for url in sources)
                        text += citation_text
                        yield 'data: ' + json.dumps({'type': 'delta', 'text': citation_text}, ensure_ascii=False) + '\n\n'
        except GeneratorExit:
            status = 'interrupted'
            raise
        except Exception as e:
            status = 'error'
            yield 'data: ' + json.dumps({'type': 'error', 'message': str(e)}, ensure_ascii=False) + '\n\n'
        finally:
            for activity in tool_events.values():
                if activity['status'] == 'running':
                    activity['status'] = 'interrupted'
            with db() as c:
                c.execute(
                    'UPDATE messages SET content=?,status=?,reasoning=?,reasoning_kind=?,tool_events=? WHERE id=?',
                    (text, status, reasoning, reasoning_kind, json.dumps(list(tool_events.values()), ensure_ascii=False), aid),
                )
        yield 'data: ' + json.dumps({'type': 'done', 'id': aid}, ensure_ascii=False) + '\n\n'

    return StreamingResponse(generate(), media_type='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})


@app.post('/api/conversations/{id}/messages')
def send_message(id: str, body: MessageIn):
    return send_message_impl(id, body)


@app.post('/api/conversations/{id}/messages-with-images')
async def send_message_with_images(
    id: str,
    content: str = Form(''),
    search: bool = Form(False),
    reasoning: bool = Form(False),
    intent: str = Form(''),
    use_critic: bool = Form(False),
    images: list[UploadFile] = File(default=[]),
):
    return send_message_impl(
        id,
        MessageIn(content=content, search=search, reasoning=reasoning, intent=intent, use_critic=use_critic),
        images=await parse_images(images),
    )


@app.post('/api/conversations/start')
async def start_conversation(
    content: str = Form(''),
    search: bool = Form(False),
    reasoning: bool = Form(False),
    files: list[UploadFile] = File(default=[]),
    images: list[UploadFile] = File(default=[]),
):
    documents = [await parse_document(file) for file in files]
    return send_message_impl(uid(), MessageIn(content=content, search=search, reasoning=reasoning), documents, await parse_images(images))


# ==============================================================================
# Granuler Branching Harness Endpoints: Annotate, Selective Diff-Merge, Undo, Distill, Demo Seed
# ==============================================================================


@app.post('/api/branches/{branch_id}/annotate')
def annotate_branch(branch_id: str, body: AnnotateIn):
    with db() as c:
        ensure_schema(c)
        br = convo(c, branch_id)
        if not br['parent_id']:
            raise HTTPException(400, '只能将文内分支折叠为行内批注')
        anc = c.execute('SELECT * FROM anchors WHERE id=?', (br['anchor_id'],)).fetchone()
        bmsgs = rows(c.execute('SELECT role,content FROM messages WHERE conversation_id=? AND status=? ORDER BY rowid', (branch_id, 'complete')))
        note = body.note.strip()
        if not note:
            synth = summarize_branch_fallback(anc['quote'] if anc else '', bmsgs)
            note = synth['annotation']
        note = note[:140]
        c.execute("UPDATE conversations SET resolution_state='annotated', resolution_note=? WHERE id=?", (note, branch_id))
        return {'ok': True, 'branch_id': branch_id, 'resolution_state': 'annotated', 'resolution_note': note}


@app.patch('/api/branches/{branch_id}/memory')
def toggle_branch_memory(branch_id: str, body: BranchMemoryIn):
    with db() as c:
        ensure_schema(c)
        br = convo(c, branch_id)
        if not br['parent_id']:
            raise HTTPException(400, '仅支持对文内分支设置主对话记忆开关')
        note = (br.get('resolution_note') or '').strip()
        if body.include_in_main and not note:
            anc = c.execute('SELECT quote FROM anchors WHERE id=?', (br['anchor_id'],)).fetchone()
            bmsgs = rows(c.execute('SELECT role,content FROM messages WHERE conversation_id=? AND status=? ORDER BY rowid', (branch_id, 'complete')))
            note = summarize_branch_fallback(anc['quote'] if anc else '', bmsgs)['annotation'][:140]
        c.execute(
            'UPDATE conversations SET include_in_main=?, resolution_note=? WHERE id=?',
            (1 if body.include_in_main else 0, note, branch_id),
        )
        return {'ok': True, 'branch_id': branch_id, 'include_in_main': body.include_in_main, 'resolution_note': note}


@app.post('/api/branches/{branch_id}/propose-patch')
def propose_branch_patch(branch_id: str):
    s = settings()
    protocol = s.get('protocol', 'responses')
    sdk = client(s)
    with db() as c:
        ensure_schema(c)
        br = convo(c, branch_id)
        if not br['parent_id']:
            raise HTTPException(400, '只能在文内分支上生成局部修订')
        anc = c.execute('SELECT * FROM anchors WHERE id=?', (br['anchor_id'],)).fetchone()
        if not anc:
            raise HTTPException(404, '未找到分支锚点')
        src_msg = c.execute('SELECT * FROM messages WHERE id=?', (anc['source_message_id'],)).fetchone()
        if not src_msg:
            raise HTTPException(404, '未找到关联的上级消息')
        bmsgs = rows(c.execute('SELECT role,content FROM messages WHERE conversation_id=? AND status=? ORDER BY rowid', (branch_id, 'complete')))

    model_name = s.get('fast_model') or s.get('model', 'gpt-4.1-mini')
    discussion = '\n'.join(f"{m['role']}: {m['content']}" for m in bmsgs[-6:])
    prompt = (
        '请根据下面的文内分支讨论结论，仅对原消息中被选中的目标片段做“最小化局部替换改写”，保持前后文衔接自然。\n'
        '只输出 JSON：{"proposed_text":"替换后的新片段","summary":"一句话修订说明（不超过45字）"}\n\n'
        f"【原消息全文参考】\n{src_msg['content'][:6000]}\n\n"
        f"【被选中的目标替换片段】\n{anc['quote']}\n\n"
        f"【分支讨论记录】\n{discussion}"
    )
    try:
        if protocol == 'chat_completions':
            res = sdk.chat.completions.create(model=model_name, messages=[{'role': 'user', 'content': prompt}], max_tokens=800)
            raw_out = (res.choices[0].message.content or '').strip()
        else:
            kwargs = {'model': model_name, 'input': prompt, 'max_output_tokens': 800}
            if model_name.lower().startswith('deepseek-'):
                kwargs['reasoning'] = {'effort': 'none'}
            res = sdk.responses.create(**kwargs)
            raw_out = (getattr(res, 'output_text', '') or '').strip()
        m_json = re.search(r'\{[\s\S]*\}', raw_out)
        parsed = json.loads(m_json.group(0)) if m_json else {}
        proposed = str(parsed.get('proposed_text') or '').strip()
        summary = str(parsed.get('summary') or '').strip()
        if not proposed:
            raise ValueError('empty patch')
    except Exception:
        synth = summarize_branch_fallback(anc['quote'], bmsgs)
        proposed, summary = synth['replacement'], synth['summary']

    return {
        'branch_id': branch_id,
        'source_message_id': src_msg['id'],
        'old_quote': anc['quote'],
        'proposed_text': proposed,
        'summary': summary[:120],
    }


@app.post('/api/branches/{branch_id}/apply-patch')
def apply_branch_patch(branch_id: str, body: ApplyPatchIn):
    new_segment = body.proposed_text.strip()
    if not new_segment:
        raise HTTPException(400, '修订内容不能为空')
    with db() as c:
        ensure_schema(c)
        br = convo(c, branch_id)
        if not br['parent_id']:
            raise HTTPException(400, '只能在文内分支上执行合流修订')
        anc = c.execute('SELECT * FROM anchors WHERE id=?', (br['anchor_id'],)).fetchone()
        if not anc:
            raise HTTPException(404, '未找到分支锚点')
        src_msg = c.execute('SELECT * FROM messages WHERE id=?', (anc['source_message_id'],)).fetchone()
        if not src_msg:
            raise HTTPException(404, '未找到上级消息')

        old_content = src_msg['content']
        old_quote = anc['quote']
        idx = old_content.find(old_quote)
        if idx >= 0:
            updated_content = old_content[:idx] + new_segment + old_content[idx + len(old_quote):]
        else:
            # Fallback when quote spanned rendered markdown formatting (e.g. bold/code backticks)
            tokens = [re.escape(tok) for tok in re.split(r'\s+', old_quote.strip()) if tok]
            pattern = r'[*_`~\s]*'.join(tokens[:12]) if tokens else ''
            match = re.search(pattern, old_content) if pattern else None
            if match:
                updated_content = old_content[:match.start()] + new_segment + old_content[match.end():]
            else:
                updated_content = old_content + f"\n\n> **补充说明**：{new_segment}"

        rev_id = uid()
        summary = (body.summary.strip() or f"修订了「{old_quote[:24]}」")[:140]
        c.execute(
            'INSERT INTO message_revisions(id,message_id,branch_id,old_quote,new_text,summary,previous_content) VALUES(?,?,?,?,?,?,?)',
            (rev_id, src_msg['id'], branch_id, old_quote, new_segment, summary, old_content),
        )
        c.execute('UPDATE messages SET content=? WHERE id=?', (updated_content, src_msg['id']))
        c.execute('UPDATE anchors SET quote=?, end_offset=start_offset+? WHERE id=?', (new_segment, len(new_segment), anc['id']))
        c.execute("UPDATE conversations SET resolution_state='merged', resolution_note=? WHERE id=?", (summary, branch_id))
        return {'ok': True, 'revision_id': rev_id, 'message_id': src_msg['id'], 'summary': summary}


@app.post('/api/revisions/{revision_id}/undo')
def undo_revision(revision_id: str):
    with db() as c:
        ensure_schema(c)
        rev = c.execute('SELECT * FROM message_revisions WHERE id=? AND undone=0', (revision_id,)).fetchone()
        if not rev:
            raise HTTPException(404, '未找到可撤销的修订记录')
        c.execute('UPDATE messages SET content=? WHERE id=?', (rev['previous_content'], rev['message_id']))
        c.execute('UPDATE message_revisions SET undone=1 WHERE id=?', (revision_id,))
        if rev['branch_id']:
            br = c.execute('SELECT anchor_id FROM conversations WHERE id=?', (rev['branch_id'],)).fetchone()
            if br and br['anchor_id']:
                c.execute(
                    'UPDATE anchors SET quote=?, end_offset=start_offset+? WHERE id=?',
                    (rev['old_quote'], len(rev['old_quote']), br['anchor_id']),
                )
            c.execute("UPDATE conversations SET resolution_state='open', resolution_note='' WHERE id=?", (rev['branch_id'],))
        return {'ok': True}


@app.get('/api/conversations/{id}/distill')
def distill_conversation(id: str):
    with db() as c:
        ensure_schema(c)
        target = convo(c, id)
        root = convo(c, target['root_id'])
        root_messages = rows(c.execute('SELECT role,content FROM messages WHERE conversation_id=? ORDER BY rowid', (root['id'],)))
        md = compile_distilled_markdown(root_messages)
        return {'title': root['title'], 'markdown': md}
