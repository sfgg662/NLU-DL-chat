import base64
import json
import re
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlparse

import fitz
from fastapi import FastAPI, HTTPException, UploadFile, File, Form
from fastapi.responses import Response, StreamingResponse
from openai import OpenAI
from pydantic import BaseModel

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

with db() as c:
    c.executescript('''
    CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, root_id TEXT NOT NULL, parent_id TEXT, anchor_id TEXT, title TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'complete', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS anchors(id TEXT PRIMARY KEY, source_message_id TEXT NOT NULL, start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL, quote TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, root_id TEXT NOT NULL, filename TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chunks(id TEXT PRIMARY KEY, document_id TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS message_images(id TEXT PRIMARY KEY, message_id TEXT NOT NULL, filename TEXT NOT NULL, media_type TEXT NOT NULL, data BLOB NOT NULL);
    ''')
    if 'reasoning' not in {r['name'] for r in c.execute('PRAGMA table_info(messages)')}:
        c.execute("ALTER TABLE messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT ''")
    if 'reasoning_requested' not in {r['name'] for r in c.execute('PRAGMA table_info(messages)')}:
        c.execute('ALTER TABLE messages ADD COLUMN reasoning_requested INTEGER NOT NULL DEFAULT 0')
    if 'reasoning_kind' not in {r['name'] for r in c.execute('PRAGMA table_info(messages)')}:
        c.execute("ALTER TABLE messages ADD COLUMN reasoning_kind TEXT NOT NULL DEFAULT 'summary'")
    if 'tool_events' not in {r['name'] for r in c.execute('PRAGMA table_info(messages)')}:
        c.execute("ALTER TABLE messages ADD COLUMN tool_events TEXT NOT NULL DEFAULT '[]'")
    if 'coordinate_type' not in {r['name'] for r in c.execute('PRAGMA table_info(anchors)')}:
        c.execute("ALTER TABLE anchors ADD COLUMN coordinate_type TEXT NOT NULL DEFAULT 'raw'")
    if 'title_status' not in {r['name'] for r in c.execute('PRAGMA table_info(conversations)')}:
        c.execute("ALTER TABLE conversations ADD COLUMN title_status TEXT NOT NULL DEFAULT 'ready'")
    # A restart cannot resume an in-memory title task; retain the fallback title.
    c.execute("UPDATE conversations SET title_status='ready' WHERE title_status='pending'")

def uid(): return uuid.uuid4().hex
def rows(cur): return [dict(r) for r in cur.fetchall()]
def field(value, name, default=None):
    return value.get(name, default) if isinstance(value, dict) else getattr(value, name, default)

def add_citation(sources, annotation):
    citation = field(annotation, 'url_citation') or annotation
    url = field(citation, 'url')
    if not isinstance(url, str): return
    try:
        parsed = urlparse(url)
        if parsed.scheme in ('http', 'https') and parsed.netloc and url not in sources:
            sources.append(url)
    except ValueError:
        pass
def settings():
    try: return json.loads(CONFIG.read_text(encoding='utf-8'))
    except (FileNotFoundError, ValueError): return {}
def public_settings(s): return {'model': s.get('model', 'gpt-4.1-mini'), 'base_url': s.get('base_url', ''), 'search': s.get('search', False), 'has_api_key': bool(s.get('api_key')), 'api_key_length': len(s.get('api_key', ''))}
def client(s):
    if not s.get('api_key'): raise HTTPException(400, '请先在设置中配置 API Key')
    return OpenAI(api_key=s['api_key'], base_url=s.get('base_url') or None, timeout=90)
def convo(c, id):
    item = c.execute('SELECT * FROM conversations WHERE id=?', (id,)).fetchone()
    if not item: raise HTTPException(404, '会话不存在')
    return dict(item)

class Settings(BaseModel):
    model: str = 'gpt-4.1-mini'
    base_url: str = ''
    api_key: str = ''
    search: bool = False
class Branch(BaseModel):
    source_message_id: str
    start_offset: int
    end_offset: int
    quote: str
    coordinate_type: str = 'raw'
class MessageIn(BaseModel):
    content: str
    search: bool = False
    reasoning: bool = False
class RenameIn(BaseModel):
    title: str

@app.get('/api/settings')
def get_settings(): return public_settings(settings())

@app.put('/api/settings')
def put_settings(body: Settings):
    if not body.model.strip(): raise HTTPException(400, '请输入模型名称')
    s = body.model_dump()
    s['api_key'] = body.api_key.strip() or settings().get('api_key', '')
    CONFIG.write_text(json.dumps(s, ensure_ascii=False), encoding='utf-8')
    return public_settings(s)

@app.delete('/api/settings/api-key')
def delete_key():
    s = settings(); s.pop('api_key', None)
    CONFIG.write_text(json.dumps(s, ensure_ascii=False), encoding='utf-8')
    return public_settings(s)

@app.post('/api/settings/test')
def test_settings(body: Settings):
    s = body.model_dump(); s['api_key'] = body.api_key.strip() or settings().get('api_key', '')
    try:
        client(s).responses.create(model=s['model'], input='Reply OK.', max_output_tokens=16)
        return {'ok': True}
    except HTTPException: raise
    except Exception as e: raise HTTPException(400, str(e))

@app.get('/api/conversations')
def list_conversations():
    with db() as c: return rows(c.execute('SELECT * FROM conversations WHERE parent_id IS NULL ORDER BY created_at DESC, rowid DESC'))

@app.post('/api/conversations')
def create_conversation():
    id = uid()
    with db() as c:
        c.execute('INSERT INTO conversations(id,root_id,title) VALUES(?,?,?)', (id,id,'新对话'))
        return convo(c,id)

@app.get('/api/conversations/{id}')
def get_conversation(id: str):
    with db() as c:
        item = convo(c,id)
        item['messages'] = rows(c.execute('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid', (id,)))
        for message in item['messages']:
            message['images'] = rows(c.execute('SELECT id,filename,media_type FROM message_images WHERE message_id=? ORDER BY rowid', (message['id'],)))
        item['branches'] = rows(c.execute('SELECT c.id,c.parent_id,a.* FROM conversations c JOIN anchors a ON c.anchor_id=a.id WHERE c.parent_id=? ORDER BY c.rowid', (id,)))
        item['documents'] = rows(c.execute('SELECT * FROM documents WHERE root_id=?', (item['root_id'],)))
        return item

@app.patch('/api/conversations/{id}')
def rename_conversation(id: str, body: RenameIn):
    title = ' '.join(body.title.split())
    if not title or len(title) > 80: raise HTTPException(400, '标题长度须为 1 至 80 个字符')
    with db() as c:
        item = convo(c,id)
        if item['parent_id']: raise HTTPException(400, '只能重命名主会话')
        c.execute("UPDATE conversations SET title=?, title_status='ready' WHERE id=?", (title,id))
        return convo(c,id)

def generate_title(sdk, model, conversation_id, question):
    try:
        kwargs = {'model':model, 'input':'请根据以下用户的第一条消息拟一个简洁的会话标题。只输出标题，不加引号和解释，尽量不超过15个汉字。\n\n用户消息：\n'+question[:4000], 'max_output_tokens':128, 'timeout':20}
        if model.lower().startswith('deepseek-'): kwargs['reasoning'] = {'effort':'none'}
        result = sdk.responses.create(**kwargs)
        title = ' '.join((getattr(result, 'output_text', '') or '').split()).strip(' "\'“”‘’《》#')[:40].strip()
        with db() as c:
            if title:
                c.execute("UPDATE conversations SET title=?, title_status='ready' WHERE id=? AND title_status='pending'", (title,conversation_id))
            else:
                c.execute("UPDATE conversations SET title_status='ready' WHERE id=? AND title_status='pending'", (conversation_id,))
    except Exception:
        with db() as c:
            c.execute("UPDATE conversations SET title_status='ready' WHERE id=? AND title_status='pending'", (conversation_id,))

def start_title_generation(sdk, model, conversation_id, question):
    threading.Thread(target=generate_title, args=(sdk,model,conversation_id,question), daemon=True).start()

@app.delete('/api/conversations/{id}')
def delete_conversation(id: str):
    with db() as c:
        root = convo(c,id)
        if root['parent_id']: raise HTTPException(400, '只能删除主会话')
        c.execute('DELETE FROM chunks WHERE document_id IN (SELECT id FROM documents WHERE root_id=?)', (id,))
        c.execute('DELETE FROM documents WHERE root_id=?', (id,))
        c.execute('DELETE FROM anchors WHERE id IN (SELECT anchor_id FROM conversations WHERE root_id=?)', (id,))
        c.execute('DELETE FROM message_images WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE root_id=?))', (id,))
        c.execute('DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE root_id=?)', (id,))
        c.execute('DELETE FROM conversations WHERE root_id=?', (id,))
    return {'ok': True}

@app.get('/api/messages/{message_id}/images/{image_id}')
def message_image(message_id: str, image_id: str):
    with db() as c:
        image = c.execute('SELECT media_type,data FROM message_images WHERE id=? AND message_id=?', (image_id,message_id)).fetchone()
        if not image: raise HTTPException(404, '图片不存在')
        return Response(content=image['data'], media_type=image['media_type'], headers={'X-Content-Type-Options':'nosniff','Cache-Control':'private, max-age=3600'})

@app.post('/api/conversations/{id}/branches')
def branch(id: str, body: Branch):
    with db() as c:
        parent = convo(c,id)
        if parent['parent_id']: raise HTTPException(400, '暂不支持三级会话')
        m = c.execute('SELECT * FROM messages WHERE id=? AND conversation_id=?', (body.source_message_id,id)).fetchone()
        # Offsets are UTF-16 code units, matching the browser's DOM API.
        if not m or m['role'] != 'assistant' or m['status'] != 'complete': raise HTTPException(400, '请选择已完成的模型回复')
        if body.coordinate_type not in ('raw', 'rendered') or body.start_offset < 0 or body.end_offset <= body.start_offset or not body.quote.strip() or len(body.quote) > 10000: raise HTTPException(400, '选区无效')
        if body.coordinate_type == 'raw':
            raw = m['content'].encode('utf-16-le')
            try: selected = raw[body.start_offset*2:body.end_offset*2].decode('utf-16-le')
            except UnicodeDecodeError: raise HTTPException(400, '选区无效')
            if selected != body.quote: raise HTTPException(400, '选区已失效，请重新选择')
        aid, cid = uid(), uid()
        c.execute('INSERT INTO anchors(id,source_message_id,start_offset,end_offset,quote,coordinate_type) VALUES(?,?,?,?,?,?)', (aid,body.source_message_id,body.start_offset,body.end_offset,body.quote,body.coordinate_type))
        c.execute('INSERT INTO conversations(id,root_id,parent_id,anchor_id,title) VALUES(?,?,?,?,?)', (cid,parent['root_id'],id,aid,'文内问答'))
        return {'id': cid}

@app.get('/api/conversations/{id}/navigation')
def navigation(id: str):
    with db() as c:
        root = convo(c,id)['root_id']
        return rows(c.execute('''SELECT m.id,CASE WHEN trim(m.content)='' THEN '[图片]' ELSE m.content END AS content,m.conversation_id,c.parent_id,a.source_message_id
          FROM messages m JOIN conversations c ON c.id=m.conversation_id LEFT JOIN anchors a ON a.id=c.anchor_id
          WHERE c.root_id=? AND m.role='user' ORDER BY m.rowid''', (root,)))

async def parse_document(file: UploadFile):
    if not file.filename or not file.filename.lower().endswith('.pdf'): raise HTTPException(400, '请上传 PDF 文件')
    content = await file.read()
    if len(content) > 30*1024*1024: raise HTTPException(400, '文件不能超过 30 MB')
    try:
        pdf = fitz.open(stream=content, filetype='pdf')
        pages = [(i+1, page.get_text()) for i,page in enumerate(pdf)]
        pdf.close()
    except Exception: raise HTTPException(400, '无法读取 PDF 文件')
    if not any(t.strip() for _,t in pages): raise HTTPException(400, '未提取到文字，暂不支持扫描件')
    return {'filename': file.filename, 'pages': pages}

async def parse_images(files: list[UploadFile]):
    if len(files)>4: raise HTTPException(400, '每条消息最多上传 4 张图片')
    result = []
    for file in files:
        data = await file.read(4*1024*1024+1)
        if len(data)>4*1024*1024: raise HTTPException(400, '每张图片不能超过 4 MB')
        if data.startswith(b'\x89PNG\r\n\x1a\n'): media, kind = 'image/png', 'png'
        elif data.startswith(b'\xff\xd8\xff'): media, kind = 'image/jpeg', 'jpeg'
        elif data.startswith((b'GIF87a', b'GIF89a')): media, kind = 'image/gif', 'gif'
        elif data.startswith(b'RIFF') and data[8:12]==b'WEBP': media, kind = 'image/webp', 'webp'
        else: raise HTTPException(400, '仅支持有效的 PNG、JPEG、GIF 和 WebP 图片')
        try:
            if kind == 'webp':
                # MuPDF does not necessarily include a WebP decoder. Read the
                # standard WebP container header without trusting the filename.
                if len(data)<30 or int.from_bytes(data[4:8],'little')+8>len(data): raise ValueError('invalid webp')
                chunk = data[12:16]
                if chunk == b'VP8X':
                    width=1+int.from_bytes(data[24:27],'little'); height=1+int.from_bytes(data[27:30],'little')
                elif chunk == b'VP8L' and data[20]==0x2f:
                    bits=int.from_bytes(data[21:25],'little'); width=1+(bits&0x3fff); height=1+((bits>>14)&0x3fff)
                elif chunk == b'VP8 ' and data[23:26]==b'\x9d\x01\x2a':
                    width=int.from_bytes(data[26:28],'little')&0x3fff; height=int.from_bytes(data[28:30],'little')&0x3fff
                else: raise ValueError('invalid webp header')
            else:
                image = fitz.open(stream=data, filetype=kind)
                try:
                    if image.page_count<1: raise ValueError('empty image')
                    width,height=image[0].rect.width,image[0].rect.height
                finally: image.close()
            if not (0<width<=8192 and 0<height<=8192): raise ValueError('invalid dimensions')
        except Exception: raise HTTPException(400, '图片损坏或尺寸过大')
        result.append({'id':uid(),'filename':(file.filename or 'image')[:200], 'media_type':media, 'data':data})
    return result

def supports_images(model):
    return model.lower().strip() in ('deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp')

def save_document(c, root_id, document):
    id = uid()
    c.execute('INSERT INTO documents VALUES(?,?,?,?)', (id,root_id,document['filename'],'ready'))
    for page,text in document['pages']:
        for start in range(0,len(text),1500):
            c.execute('INSERT INTO chunks VALUES(?,?,?,?)', (uid(),id,page,text[start:start+1500]))
    return {'id':id,'filename':document['filename'],'status':'ready'}

@app.post('/api/documents')
async def upload_document(root_id: str = Form(...), file: UploadFile = File(...)):
    document = await parse_document(file)
    with db() as c:
        root = convo(c,root_id)
        if root['parent_id']: raise HTTPException(400, '文档必须关联主会话')
        return save_document(c,root_id,document)

def document_context(c, root_id, question):
    chunks = rows(c.execute('''SELECT d.filename,ch.document_id,ch.page,ch.text FROM chunks ch
        JOIN documents d ON d.id=ch.document_id WHERE d.root_id=? AND trim(ch.text)<>'' ORDER BY d.rowid,ch.rowid''', (root_id,)))
    if not chunks: return ''
    budget = 30000
    total = sum(len(x['text']) for x in chunks)
    if total <= budget:
        chosen = chunks
    else:
        # Match English words and Chinese bigrams, but prefer broad coverage for
        # requests to explain an entire paper or when no terms match.
        lower = question.lower()
        terms = re.findall(r'[a-z0-9]{3,}', lower)
        for run in re.findall(r'[\u4e00-\u9fff]{2,}', lower):
            terms.extend(run[i:i+2] for i in range(len(run)-1))
        scores = [sum(min(x['text'].lower().count(t), 3) for t in terms) for x in chunks]
        general = bool(re.search(r'全文|整篇|整个|概述|总结|综述|这[份篇个]|这篇|这份|论文内容|详细讲解|summari[sz]e|whole|entire|this (paper|pdf|document)', lower, re.I))
        selected = []; selected_documents = set(); size = 0
        # Give each uploaded document representation before selecting other passages.
        for i, chunk in enumerate(chunks):
            if chunk['document_id'] not in selected_documents and size + len(chunk['text']) <= budget:
                selected.append(i); selected_documents.add(chunk['document_id']); size += len(chunk['text'])
        if general or not any(scores):
            count = min(len(chunks), 20)
            order = [round(i * (len(chunks)-1) / max(1, count-1)) for i in range(count)]
        else:
            order = sorted(range(len(chunks)), key=lambda i: (-scores[i], i))
        for i in order:
            if i in selected: continue
            if size + len(chunks[i]['text']) > budget: continue
            selected.append(i); size += len(chunks[i]['text'])
        chosen = [chunks[i] for i in sorted(selected)]
    partial = len(chosen) < len(chunks)
    excerpt = '\n\n'.join(f"[{x['filename']} 第{x['page']}页] {x['text']}" for x in chosen)
    coverage = '仅为部分摘录，未提供全文；说明局限，不要声称已读完全文。' if partial else '以下为已上传文档提取出的全部非空文本。'
    return '用户已上传以下 PDF，文档文本由应用提取并提供在本消息中；不要说没有收到文档。' + coverage + '回答时引用文件名和页码：\n' + excerpt

def build_context(c, conversation, question, model='deepseek-flash'):
    messages = []
    if conversation['parent_id']:
        anchor = c.execute('SELECT * FROM anchors WHERE id=?', (conversation['anchor_id'],)).fetchone()
        source = c.execute('SELECT rowid,* FROM messages WHERE id=?', (anchor['source_message_id'],)).fetchone()
        history = rows(c.execute('SELECT id,role,content FROM messages WHERE conversation_id=? AND rowid<=? AND status=? ORDER BY rowid', (conversation['parent_id'],source['rowid'],'complete')))
        messages.extend(history)
        messages.append({'role':'user','content':'我想针对上一条回复中的这段文字提问：\n'+anchor['quote']})
    history = rows(c.execute('SELECT id,role,content FROM messages WHERE conversation_id=? AND status=? ORDER BY rowid', (conversation['id'],'complete')))
    messages.extend(history)
    document = document_context(c, conversation['root_id'], question)
    # Reserve space for the current document rather than truncating it as old history.
    history_budget = max(10000, 50000 - len(document))
    total = 0; kept = []; truncated = False
    for m in reversed(messages):
        if total + len(m['content']) > history_budget:
            remaining = history_budget - total
            if remaining > 0: kept.append({**m, 'content': m['content'][-remaining:]})
            truncated = True
            break
        kept.append(m); total += len(m['content'])
    result = list(reversed(kept))
    if document: result.insert(0, {'role':'system', 'content':document})
    # Retain recent image attachments alongside their user messages. Keep the
    # encoded request under the provider's body-size limit.
    image_bytes = 0
    for message in reversed(result):
        message_id = message.pop('id', None)
        if not message_id or message['role'] != 'user': continue
        images = rows(c.execute('SELECT media_type,data FROM message_images WHERE message_id=? ORDER BY rowid', (message_id,)))
        selected = []
        for image in images:
            if supports_images(model) and image_bytes+len(image['data'])<=16*1024*1024:
                image_bytes+=len(image['data']); selected.append(image)
            else: truncated = True
        if selected:
            message['content'] = [{'type':'input_text','text':message['content'] or '请描述并分析这些图片。'}]+[
                {'type':'input_image','image_url':'data:'+image['media_type']+';base64,'+base64.b64encode(image['data']).decode('ascii'),'detail':'auto'} for image in selected]
        elif images:
            message['content'] = (message['content'] or '用户发送了图片。')+'（该图片未包含在当前请求中。）'
    return result, truncated

def send_message_impl(id: str, body: MessageIn, draft_documents=None, images=None):
    images = images or []
    if not body.content.strip() and not images: raise HTTPException(400, '请输入问题或添加图片')
    s = settings(); sdk = client(s)
    if images and not supports_images(s.get('model','')): raise HTTPException(400, '当前模型不支持图片，请在设置中选择 deepseek-flash')
    with db() as c:
        if draft_documents is not None:
            c.execute('INSERT INTO conversations(id,root_id,title) VALUES(?,?,?)', (id,id,'新对话'))
            for document in draft_documents: save_document(c,id,document)
        conversation = convo(c,id)
        mid, aid = uid(), uid()
        is_first = not conversation['parent_id'] and not c.execute("SELECT 1 FROM messages WHERE conversation_id=? AND role='user' LIMIT 1", (id,)).fetchone()
        c.execute('INSERT INTO messages(id,conversation_id,role,content) VALUES(?,?,?,?)', (mid,id,'user',body.content.strip()))
        for image in images:
            c.execute('INSERT INTO message_images VALUES(?,?,?,?,?)',(image['id'],mid,image['filename'],image['media_type'],image['data']))
        if is_first and conversation['title'] == '新对话':
            c.execute("UPDATE conversations SET title=?,title_status='pending' WHERE id=?", ((' '.join(body.content.split())[:30] or '图片内容解析'),id))
        else:
            is_first = False
        context, truncated = build_context(c,conversation,body.content,s.get('model',''))
        c.execute('INSERT INTO messages(id,conversation_id,role,content,status,reasoning_requested) VALUES(?,?,?,?,?,?)', (aid,id,'assistant','','generating',int(body.reasoning)))
    if is_first: start_title_generation(sdk,s.get('model','gpt-4.1-mini'),id,body.content.strip() or '图片内容解析')
    def generate():
        text = ''; reasoning = ''; reasoning_kind = 'summary'; status = 'complete'; sources = []
        tool_events = {}; phase = 'reasoning' if body.reasoning else 'body'
        def update_tool(event, done=False):
            item = field(event, 'item') or {}
            key = str(field(event, 'output_index', field(event, 'item_id', field(item, 'id', 'web'))))
            action = field(item, 'action') or {}
            action_type = field(action, 'type', '')
            prev = tool_events.get(key, {})
            kind = ('read' if action_type in ('open_page', 'find_in_page') or field(item, 'kind') == 'read_link' else prev.get('kind', 'search'))
            current = {'id':key, 'area':prev.get('area',phase), 'kind':kind, 'status':'running'}
            if done:
                current['status'] = 'failed' if field(item, 'status') == 'failed' else 'complete'
                found = field(action, 'sources', field(item, 'sources'))
                if isinstance(found, list): current['count'] = len(found)
            tool_events[key] = current
            return 'data: '+json.dumps({'type':'tool_event','event':current},ensure_ascii=False)+'\n\n'
        try:
            yield 'data: '+json.dumps({'type':'start','conversation_id':id,'user_id':mid,'assistant_id':aid},ensure_ascii=False)+'\n\n'
            if truncated: yield 'data: '+json.dumps({'type':'notice','message':'部分较早的对话或图片未包含在本次请求中。'},ensure_ascii=False)+'\n\n'
            kwargs = {'model': s.get('model','gpt-4.1-mini'), 'input': context, 'stream': True}
            is_deepseek = s.get('model','').lower().startswith('deepseek-')
            if body.search:
                kwargs['tools'] = [{'type':'deepseek_web_search'}, {'type':'deepseek_read_url'}] if is_deepseek else [{'type':'web_search'}]
            if is_deepseek: kwargs['reasoning'] = {'effort': 'high' if body.reasoning else 'none'}
            elif body.reasoning: kwargs['reasoning'] = {'effort': 'medium', 'summary': 'auto'}
            response = None
            with sdk.responses.create(**kwargs) as stream:
                for event in stream:
                    if event.type == 'response.output_text.delta':
                        phase = 'body'
                        text += event.delta
                        # With reasoning enabled, hold the answer until the provider has
                        # finished all reasoning, including after any tool calls.
                        if not body.reasoning:
                            yield 'data: '+json.dumps({'type':'delta','text':event.delta},ensure_ascii=False)+'\n\n'
                    elif event.type in ('response.reasoning_summary_text.delta', 'response.reasoning_text.delta'):
                        phase = 'reasoning'
                        reasoning_kind = 'content' if event.type == 'response.reasoning_text.delta' else 'summary'
                        reasoning += event.delta
                        yield 'data: '+json.dumps({'type':'reasoning','text':event.delta,'kind':reasoning_kind},ensure_ascii=False)+'\n\n'
                    elif event.type == 'response.reasoning_summary_part.added' and reasoning:
                        reasoning += '\n\n'
                        yield 'data: '+json.dumps({'type':'reasoning','text':'\n\n','kind':reasoning_kind},ensure_ascii=False)+'\n\n'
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
                for item in getattr(response,'output',[]) or []:
                    if getattr(item, 'type', '') == 'reasoning' and not reasoning:
                        parts = getattr(item, 'content', None) or getattr(item, 'summary', None) or []
                        reasoning = '\n\n'.join(getattr(part,'text','') for part in parts if getattr(part,'text',None))
                        if reasoning:
                            reasoning_kind = 'content' if getattr(item, 'content', None) else 'summary'
                            yield 'data: '+json.dumps({'type':'reasoning','text':reasoning,'kind':reasoning_kind},ensure_ascii=False)+'\n\n'
                    for part in getattr(item,'content',[]) or []:
                        for a in getattr(part,'annotations',[]) or []:
                            add_citation(sources, a)
                for activity in tool_events.values():
                    if activity['status'] == 'running':
                        activity['status'] = 'interrupted'
                        yield 'data: '+json.dumps({'type':'tool_event','event':activity},ensure_ascii=False)+'\n\n'
                if body.reasoning:
                    for start in range(0, len(text), 96):
                        yield 'data: '+json.dumps({'type':'delta','text':text[start:start+96]},ensure_ascii=False)+'\n\n'
                        time.sleep(0.01)
                if sources:
                    citation_text = '\n\n参考来源：\n'+'\n'.join(f'- <{url}>' for url in sources)
                    text += citation_text
                    yield 'data: '+json.dumps({'type':'delta','text':citation_text},ensure_ascii=False)+'\n\n'
        except GeneratorExit:
            status = 'interrupted'
            raise
        except Exception as e:
            status = 'error'
            yield 'data: '+json.dumps({'type':'error','message':str(e)},ensure_ascii=False)+'\n\n'
        finally:
            for activity in tool_events.values():
                if activity['status'] == 'running': activity['status'] = 'interrupted'
            with db() as c: c.execute('UPDATE messages SET content=?,status=?,reasoning=?,reasoning_kind=?,tool_events=? WHERE id=?', (text,status,reasoning,reasoning_kind,json.dumps(list(tool_events.values()),ensure_ascii=False),aid))
        yield 'data: '+json.dumps({'type':'done','id':aid},ensure_ascii=False)+'\n\n'
    return StreamingResponse(generate(), media_type='text/event-stream', headers={'Cache-Control':'no-cache','X-Accel-Buffering':'no'})

@app.post('/api/conversations/{id}/messages')
def send_message(id: str, body: MessageIn):
    return send_message_impl(id,body)

@app.post('/api/conversations/{id}/messages-with-images')
async def send_message_with_images(id: str, content: str = Form(''), search: bool = Form(False), reasoning: bool = Form(False), images: list[UploadFile] = File(default=[])):
    return send_message_impl(id,MessageIn(content=content,search=search,reasoning=reasoning),images=await parse_images(images))

@app.post('/api/conversations/start')
async def start_conversation(content: str = Form(''), search: bool = Form(False), reasoning: bool = Form(False), files: list[UploadFile] = File(default=[]), images: list[UploadFile] = File(default=[])):
    documents = [await parse_document(file) for file in files]
    return send_message_impl(uid(), MessageIn(content=content,search=search,reasoning=reasoning), documents, await parse_images(images))
