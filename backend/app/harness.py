import io
import json
import re
import time
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

import fitz

TEXT_CODE_EXTENSIONS = {
    '.md': ('markdown', '节'),
    '.markdown': ('markdown', '节'),
    '.txt': ('text', '段'),
    '.py': ('code', '行'),
    '.ts': ('code', '行'),
    '.tsx': ('code', '行'),
    '.js': ('code', '行'),
    '.jsx': ('code', '行'),
    '.cpp': ('code', '行'),
    '.c': ('code', '行'),
    '.h': ('code', '行'),
    '.java': ('code', '行'),
    '.go': ('code', '行'),
    '.rs': ('code', '行'),
    '.sql': ('code', '行'),
    '.sh': ('code', '行'),
    '.json': ('code', '行'),
    '.yaml': ('code', '行'),
    '.yml': ('code', '行'),
    '.toml': ('code', '行'),
    '.csv': ('text', '行'),
}

SUPPORTED_DOC_EXTENSIONS = {'.pdf', '.docx', *TEXT_CODE_EXTENSIONS.keys()}

# Bilingual CS / NLU / DL / Systems concept expansion table so Chinese queries retrieve English chunks accurately.
BILINGUAL_CONCEPTS: list[tuple[tuple[str, ...], tuple[str, ...]]] = [
    (('注意力', '自注意力'), ('attention', 'self-attention', 'scaled', 'dot-product')),
    (('多头',), ('multi-head', 'heads', 'subspaces')),
    (('位置编码', '正弦'), ('positional', 'encoding', 'sinusoidal', 'embedding')),
    (('梯度', '消失', '饱和'), ('gradient', 'gradients', 'vanishing', 'softmax')),
    (('复杂度', '耗时', '开销'), ('complexity', 'cost', 'flops', 'sequential', 'operations')),
    (('并行', '串行'), ('parallel', 'parallelization', 'sequential', 'auto-regressive')),
    (('解码', '编码', '掩码'), ('decoder', 'encoder', 'mask', 'masking')),
    (('残差', '归一化'), ('residual', 'normalization', 'layernorm')),
    (('过拟合', '正则', '平滑'), ('dropout', 'regularization', 'smoothing')),
    (('消融', '实验', '结果', '指标'), ('ablation', 'variations', 'results', 'bleu', 'perplexity', 'table')),
    (('局限', '缺点', '瓶颈'), ('limitation', 'bottleneck', 'constraint', 'future')),
    (('限流', '令牌桶', '滑动窗口'), ('rate', 'limit', 'limiter', 'token', 'bucket', 'sliding', 'window')),
    (('并发', '竞态', '原子', '锁'), ('concurrency', 'race', 'condition', 'atomic', 'lua', 'eval', 'mutex')),
    (('缓存', '过期', '内存', '状态'), ('redis', 'cache', 'ttl', 'expire', 'memory')),
    (('误差', '边界', '突发', '流量'), ('boundary', 'burst', 'spike', 'drift', 'precision')),
    (('公式', '推导', '方差', '均值'), ('formula', 'equation', 'variance', 'mean', 'proof')),
]

PROVIDER_PRESETS = [
    {
        'id': 'demo',
        'name': '本地演示 Harness',
        'subtitle': '免 API Key · 开箱体验全部交互',
        'protocol': 'demo',
        'model': 'granuler-demo-r1',
        'fast_model': 'granuler-demo-flash',
        'reviewer_model': 'granuler-demo-critic',
        'base_url': '',
        'requires_key': False,
    },
    {
        'id': 'deepseek-responses',
        'name': 'DeepSeek (Responses)',
        'subtitle': '支持原生思考流与联网工具',
        'protocol': 'responses',
        'model': 'deepseek-flash',
        'fast_model': 'deepseek-flash',
        'reviewer_model': 'deepseek-flash',
        'base_url': 'https://api.deepseek.com',
        'requires_key': True,
    },
    {
        'id': 'deepseek-chat',
        'name': 'DeepSeek (Chat API)',
        'subtitle': '兼容 deepseek-reasoner / deepseek-chat',
        'protocol': 'chat_completions',
        'model': 'deepseek-reasoner',
        'fast_model': 'deepseek-chat',
        'reviewer_model': 'deepseek-chat',
        'base_url': 'https://api.deepseek.com/v1',
        'requires_key': True,
    },
    {
        'id': 'openai',
        'name': 'OpenAI',
        'subtitle': 'Responses API · GPT / o 系列',
        'protocol': 'responses',
        'model': 'gpt-4.1-mini',
        'fast_model': 'gpt-4.1-mini',
        'reviewer_model': 'gpt-4.1',
        'base_url': '',
        'requires_key': True,
    },
    {
        'id': 'compatible',
        'name': '通用兼容厂商 (通义/硅基/Kimi)',
        'subtitle': '标准 OpenAI Chat Completions (/v1)',
        'protocol': 'chat_completions',
        'model': 'Qwen/Qwen2.5-72B-Instruct',
        'fast_model': 'Qwen/Qwen2.5-7B-Instruct',
        'reviewer_model': 'Qwen/Qwen2.5-72B-Instruct',
        'base_url': 'https://api.siliconflow.cn/v1',
        'requires_key': True,
    },
    {
        'id': 'ollama',
        'name': '本机 Ollama (免 Key)',
        'subtitle': '本地离线开源模型 127.0.0.1:11434',
        'protocol': 'chat_completions',
        'model': 'qwen2.5:7b',
        'fast_model': 'qwen2.5:7b',
        'reviewer_model': 'qwen2.5:7b',
        'base_url': 'http://127.0.0.1:11434/v1',
        'requires_key': False,
    },
]


def detect_extension(filename: str) -> str:
    lower = (filename or '').lower().strip()
    dot = lower.rfind('.')
    return lower[dot:] if dot >= 0 else ''


def parse_docx_bytes(content: bytes) -> list[tuple[int, str, str]]:
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as zf:
            xml_bytes = zf.read('word/document.xml')
    except Exception as exc:
        raise ValueError('无法读取 Word (.docx) 文件') from exc
    root = ET.fromstring(xml_bytes)
    paragraphs: list[str] = []
    for p in root.iter():
        if p.tag.endswith('}p'):
            runs = [node.text for node in p.iter() if node.tag.endswith('}t') and node.text]
            line = ''.join(runs).strip()
            if line:
                paragraphs.append(line)
    if not paragraphs:
        raise ValueError('Word 文档中未提取到有效文字')
    pages: list[tuple[int, str, str]] = []
    buf: list[str] = []
    size = 0
    sec = 1
    for para in paragraphs:
        buf.append(para)
        size += len(para)
        if size >= 1400:
            pages.append((sec, f'第{sec}节', '\n'.join(buf)))
            buf = []
            size = 0
            sec += 1
    if buf:
        pages.append((sec, f'第{sec}节', '\n'.join(buf)))
    return pages


def parse_text_or_code_bytes(filename: str, ext: str, content: bytes) -> list[tuple[int, str, str]]:
    text = None
    for enc in ('utf-8-sig', 'utf-8', 'gb18030'):
        try:
            text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise ValueError(f'无法按文本编码读取 {filename}')
    if not text.strip():
        raise ValueError('文件中没有可提取的文本内容')

    kind, unit = TEXT_CODE_EXTENSIONS.get(ext, ('text', '段'))
    lines = text.splitlines()
    slices: list[tuple[int, str, str]] = []

    if kind == 'code' or unit == '行':
        step = 45
        idx = 1
        for start in range(0, len(lines), step):
            block = lines[start:start + step]
            if not any(l.strip() for l in block):
                continue
            end_line = start + len(block)
            numbered = '\n'.join(f'{start + i + 1:>4} | {line}' for i, line in enumerate(block))
            slices.append((idx, f'第{start + 1}-{end_line}行', numbered))
            idx += 1
    else:
        # Markdown / plain text: split by headings or ~1400-char blocks
        blocks: list[tuple[str, list[str]]] = []
        current_title = ''
        current_lines: list[str] = []
        current_len = 0
        for line in lines:
            heading = re.match(r'^(#{1,3})\s+(.+)', line.strip())
            if heading and current_lines and current_len >= 350:
                blocks.append((current_title, current_lines))
                current_title = heading.group(2).strip()[:28]
                current_lines = [line]
                current_len = len(line)
            else:
                if heading and not current_title:
                    current_title = heading.group(2).strip()[:28]
                current_lines.append(line)
                current_len += len(line) + 1
                if current_len >= 1500:
                    blocks.append((current_title, current_lines))
                    current_title = ''
                    current_lines = []
                    current_len = 0
        if current_lines:
            blocks.append((current_title, current_lines))
        for idx, (title, blk) in enumerate(blocks, start=1):
            joined = '\n'.join(blk).strip()
            if not joined:
                continue
            label = f'第{idx}节·{title}' if title else f'第{idx}段'
            slices.append((idx, label, joined))

    if not slices:
        raise ValueError('文件中没有可提取的文本内容')
    return slices


def parse_document_bytes(filename: str, content: bytes) -> dict[str, Any]:
    ext = detect_extension(filename)
    if ext not in SUPPORTED_DOC_EXTENSIONS:
        raise ValueError('请上传 PDF、Word (.docx)、Markdown (.md)、TXT 或常见代码文件 (.py/.ts/.js/.cpp/.json 等)')
    if len(content) > 30 * 1024 * 1024:
        raise ValueError('文件不能超过 30 MB')

    if ext == '.pdf':
        try:
            pdf = fitz.open(stream=content, filetype='pdf')
            raw_pages = [(i + 1, f'第{i + 1}页', page.get_text()) for i, page in enumerate(pdf)]
            pdf.close()
        except Exception as exc:
            raise ValueError('无法读取 PDF 文件') from exc
        if not any(t.strip() for _, _, t in raw_pages):
            raise ValueError('未提取到文字，暂不支持扫描件')
        return {'filename': filename, 'doc_type': 'pdf', 'slices': raw_pages}

    if ext == '.docx':
        return {'filename': filename, 'doc_type': 'docx', 'slices': parse_docx_bytes(content)}

    doc_kind, _ = TEXT_CODE_EXTENSIONS.get(ext, ('text', '段'))
    return {'filename': filename, 'doc_type': doc_kind, 'slices': parse_text_or_code_bytes(filename, ext, content)}


def expand_bilingual_query_terms(question: str) -> tuple[list[str], list[str]]:
    lower = question.lower()
    base_terms = re.findall(r'[a-z0-9_]{3,}', lower)
    for run in re.findall(r'[\u4e00-\u9fff]{2,}', lower):
        if len(run) <= 4:
            base_terms.append(run)
        base_terms.extend(run[i:i + 2] for i in range(len(run) - 1))

    expanded: list[str] = []
    for zh_group, en_group in BILINGUAL_CONCEPTS:
        zh_hit = any(z in lower for z in zh_group)
        en_hit = any(e in lower for e in en_group)
        if zh_hit and not en_hit:
            expanded.extend(en_group)
        elif en_hit and not zh_hit:
            expanded.extend(zh_group)

    dedup_base = list(dict.fromkeys(base_terms))
    dedup_exp = [t for t in dict.fromkeys(expanded) if t not in dedup_base]
    return dedup_base, dedup_exp


def retrieve_chunks_hybrid(chunks: list[dict[str, Any]], question: str, budget: int = 30000) -> tuple[str, dict[str, Any]]:
    if not chunks:
        return '', {'matched': 0, 'total': 0, 'expanded_terms': [], 'slices': [], 'partial': False}

    total_chars = sum(len(x['text']) for x in chunks)
    base_terms, expanded_terms = expand_bilingual_query_terms(question)
    all_terms = base_terms + expanded_terms

    def score_chunk(chunk_text: str) -> float:
        low = chunk_text.lower()
        s = 0.0
        for t in base_terms:
            cnt = min(low.count(t), 3)
            if cnt:
                s += cnt * (2.2 if len(t) >= 4 else 1.2)
        for t in expanded_terms:
            cnt = min(low.count(t), 3)
            if cnt:
                s += cnt * 1.8
        return round(s, 2)

    scores = [score_chunk(x['text']) for x in chunks]
    lower_q = question.lower()
    general = bool(
        re.search(
            r'全文|整篇|整个|概述|总结|综述|这[份篇个]|这篇|这份|论文内容|详细讲解|summari[sz]e|whole|entire|this (paper|pdf|document|file)',
            lower_q,
            re.I,
        )
    )

    if total_chars <= budget:
        chosen_indices = list(range(len(chunks)))
    else:
        selected: list[int] = []
        selected_docs: set[str] = set()
        size = 0
        for i, chunk in enumerate(chunks):
            if chunk['document_id'] not in selected_docs and size + len(chunk['text']) <= budget:
                selected.append(i)
                selected_docs.add(chunk['document_id'])
                size += len(chunk['text'])
        if general or not any(scores):
            count = min(len(chunks), 20)
            order = [round(i * (len(chunks) - 1) / max(1, count - 1)) for i in range(count)]
        else:
            order = sorted(range(len(chunks)), key=lambda i: (-scores[i], i))
        for i in order:
            if i in selected:
                continue
            if size + len(chunks[i]['text']) > budget:
                continue
            selected.append(i)
            size += len(chunks[i]['text'])
        chosen_indices = sorted(selected)

    chosen = [chunks[i] for i in chosen_indices]
    partial = len(chosen) < len(chunks)

    def loc_tag(ch: dict[str, Any]) -> str:
        loc = ch.get('locator') or f"第{ch['page']}页"
        return f"[{ch['filename']} {loc}]"

    excerpt = '\n\n'.join(f"{loc_tag(x)} {x['text']}" for x in chosen)
    coverage = '仅为部分摘录，未提供全文；说明局限，不要声称已读完全文。' if partial else '以下为已上传文档提取出的全部非空文本。'
    prompt = (
        '用户已上传以下参考文档（PDF/代码/Markdown/Word），文档文本由应用提取并提供在本消息中；不要说没有收到文档。'
        + coverage
        + '回答时引用文件名和页码/行号（格式如 [文件名 第X页] 或 [文件名 第X-Y行]）：\n'
        + excerpt
    )

    top_ranked = sorted(chosen_indices, key=lambda i: (-scores[i], i))[:5]
    meta = {
        'matched': len(chosen),
        'total': len(chunks),
        'partial': partial,
        'expanded_terms': expanded_terms[:8],
        'slices': [
            {
                'chunk_id': chunks[i].get('id', ''),
                'document_id': chunks[i]['document_id'],
                'filename': chunks[i]['filename'],
                'page': chunks[i]['page'],
                'locator': chunks[i].get('locator') or f"第{chunks[i]['page']}页",
                'score': scores[i],
                'preview': chunks[i]['text'][:180].strip(),
            }
            for i in top_ranked
        ],
    }
    return prompt, meta


def compress_branch_turn_summary(messages: list[dict[str, Any]], quote: str, depth: int) -> str:
    user_qs = [m['content'].strip() for m in messages if m['role'] == 'user' and m['content'].strip()]
    asst_ans = [m['content'].strip() for m in messages if m['role'] == 'assistant' and m['content'].strip()]
    first_q = (user_qs[0] if user_qs else '细节追问')[:60]
    last_a = re.sub(r'\s+', ' ', asst_ans[-1] if asst_ans else '')[:140]
    return f"[L{depth} 祖先分支压缩摘要] 针对「{quote[:45]}」曾追问「{first_q}」→ 关键结论：{last_a}"


def compute_harness_metrics(
    root_messages: list[dict[str, Any]],
    branch_conversations: list[dict[str, Any]],
    branch_messages_map: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    main_chars = sum(len(m.get('content') or '') for m in root_messages)
    isolated_chars = 0
    merged_count = 0
    annotated_count = 0
    max_depth = 0
    merged_note_chars = 0

    for br in branch_conversations:
        d = int(br.get('depth') or 1)
        if d > max_depth:
            max_depth = d
        msgs = branch_messages_map.get(br['id'], [])
        isolated_chars += sum(len(m.get('content') or '') for m in msgs)
        state = br.get('resolution_state') or 'open'
        if state == 'merged':
            merged_count += 1
            merged_note_chars += len(br.get('resolution_note') or '')
        elif state == 'annotated':
            annotated_count += 1

    linear_equivalent = main_chars + isolated_chars
    net_main_payload = main_chars + merged_note_chars
    saved_chars = max(0, linear_equivalent - net_main_payload)
    saved_pct = round((saved_chars / linear_equivalent) * 100, 1) if isolated_chars > 0 and linear_equivalent > 0 else 0.0

    return {
        'main_chars': main_chars,
        'isolated_branch_chars': isolated_chars,
        'merged_note_chars': merged_note_chars,
        'saved_chars': saved_chars,
        'saved_percent': saved_pct,
        'branch_count': len(branch_conversations),
        'max_depth': max_depth,
        'annotated_count': annotated_count,
        'merged_count': merged_count,
    }


def flatten_input_for_chat_completions(context: list[dict[str, Any]]) -> list[dict[str, Any]]:
    converted: list[dict[str, Any]] = []
    for m in context:
        role = m.get('role', 'user')
        content = m.get('content', '')
        if isinstance(content, list):
            parts = []
            for p in content:
                if p.get('type') == 'input_text':
                    parts.append({'type': 'text', 'text': p.get('text', '')})
                elif p.get('type') == 'input_image':
                    parts.append({'type': 'image_url', 'image_url': {'url': p.get('image_url', '')}})
            converted.append({'role': role, 'content': parts})
        else:
            converted.append({'role': role, 'content': str(content)})
    return converted


def generate_demo_reply(
    question: str,
    is_branch: bool,
    depth: int,
    anchor_quote: str,
    intent: str,
    is_critic: bool,
    doc_meta: dict[str, Any],
) -> tuple[str, str]:
    q = f"{question} {anchor_quote}".lower()
    cite_hint = ''
    if doc_meta.get('slices'):
        top = doc_meta['slices'][0]
        cite_hint = f"（参考已检索材料 `[{top['filename']} {top['locator']}]`）"

    if is_critic or intent == 'critic':
        reasoning = (
            "正在以独立审稿视角（Second Opinion 模型）交叉审查被框选段落的隐含前提、并发安全与数值稳定性…"
        )
        if any(k in q for k in ('get', 'set', 'redis', '限流', 'token', '并发', 'atomic', 'lua')):
            body = (
                "### ⚖️ 异构模型交叉挑刺结论\n\n"
                f"原回答该段实现存在 **高并发竞态漏洞（TOCTOU Race Condition）** {cite_hint}：\n\n"
                "1. **漏洞根因**：`GET` 读取当前令牌数、在 Python 进程内计算余额、再执行 `SET` 写回，这三步**不是原子操作**。当两个请求在同一毫秒到达时，都会读到旧余额 $T_0$，导致超发令牌（限流击穿）。\n"
                "2. **时钟漂移风险**：用应用服务器本地 `time.time()` 计算补充量 $\\Delta t \\cdot r$，在多实例部署下会因节点间 NTP 时钟偏差导致令牌回退。\n"
                "3. **修订建议**：应改为单次 `EVAL` 执行 **Redis Lua 脚本**（配合 `redis.replicate_commands()` 获取 Redis 服务端单调时间），在单线程事件循环内原子完成补充与扣减。\n\n"
                "> 建议点击下方 **「🔀 局部修订主回答」** 将该非原子代码原地替换为 Lua 原子实现。"
            )
        elif any(k in q for k in ('公式', 'formula', 'softmax', 'd_k', '\\frac', 'Δt', '速率', '窗口')):
            body = (
                "### ⚖️ 异构模型交叉审视\n\n"
                f"原推导主方向成立，但遗漏了 **离散边界条件** {cite_hint}：\n\n"
                "- **精度与下溢边界**：当时间间隔 $\\Delta t \\to 0$ 且以整数存储令牌时，$\\lfloor \\Delta t \\cdot r \\rfloor$ 会持续归零，造成高频请求下的“饥饿抖动”；应保存浮点余数或改用毫秒时间戳基准。\n"
                "- **突发流量毛刺**：固定窗口切换瞬间可能承受 $2B$ 峰值，需区分**严格滑动日志**与**令牌桶突发容量 $B$** 的适用契约。"
            )
        else:
            body = (
                "### ⚖️ 第二模型交叉核验意见\n\n"
                f"针对框选片段 *「{anchor_quote[:68]}」* {cite_hint}：\n\n"
                "1. **隐含假设检查**：原表述默认输入分布平稳且单机状态一致；在极端长尾或跨节点场景下需要显式加上超时与幂等保护。\n"
                "2. **可操作改进**：如果认同此边界补充，可点下方 **「📌 折叠为行内批注」** 留在旁注，或点 **「🔀 局部修订主回答」** 将限定条件织回主文。"
            )
        return reasoning, body

    if intent == 'formula' or (is_branch and any(k in q for k in ('公式', '符号', '推导', '方差', '\\min', 'b + r', 'd_k'))):
        reasoning = "识别到数学公式选区，按符号量纲 → 边界直觉 → 离散化实现三步拆解。"
        body = (
            "### ∑ 公式符号拆解与直觉推导\n\n"
            "针对你选中的公式：\n\n"
            "$$T_{\\text{new}} = \\min\\!\\big(B,\\; T_{\\text{last}} + (t_{\\text{now}} - t_{\\text{last}}) \\cdot r\\big)$$\n\n"
            "| 符号 | 物理含义 | 工程单位建议 |\n"
            "| :--- | :--- | :--- |\n"
            "| $B$ | 桶的最大突发容量（Burst Capacity） | 个（Tokens） |\n"
            "| $r$ | 稳态平均补充速率（Refill Rate） | Tokens / ms |\n"
            "| $t_{\\text{now}} - t_{\\text{last}}$ | 距上次请求经过的时间差 $\\Delta t$ | 毫秒（整数时间戳） |\n"
            "| $\\min(B, \\cdot)$ | 钳位上界，防止闲置过久攒出无限突发配额 | 无量纲 |\n\n"
            "**核心直觉**：这是一种**惰性计算（Lazy Refill）**——不需要后台定时线程每秒往桶里加令牌，只在请求到达的瞬间按时间差一次性补齐并封顶为 $B$。"
        )
        return reasoning, body

    if depth >= 2:
        reasoning = f"当前处于 L{depth} 深度追问，Harness 已自动将上层祖先分支压缩为结论摘要，聚焦当前微观问题。"
        body = (
            f"### ↳ L{depth} 深度追问回答\n\n"
            f"沿着上一级分支的结论继续往下推 {cite_hint}：\n\n"
            "- **开销实测**：Redis 执行这段 8 行令牌桶 Lua 脚本仅涉及 1 次 `HMGET`、4 次寄存器浮点运算和 1 次 `HMSET`，单次执行耗时约 **$18\\sim 25\\,\\mu\\text{s}$**，单分片 QPS 上限仍可达 $3.5\\times 10^4$ 以上，**不会阻塞事件循环**。\n"
            "- **进一步扩展**：若单 Key 热点超过 5 万 QPS，可在网关本地按 `batch = 20` 预取小批量配额，将 Redis 调用频次再降一个数量级。\n\n"
            "如果这层细节已经打通，可以点顶部面包屑回到上级，或直接把结论提炼回主回答。"
        )
        return reasoning, body

    if is_branch:
        reasoning = "在隔离的文内分支上下文中解答局部疑问，不向主对话历史写入支线噪音。"
        body = (
            f"针对你框选的片段 *「{anchor_quote[:64]}{'…' if len(anchor_quote) > 64 else ''}」* {cite_hint}：\n\n"
            "1. **为什么这里容易踩坑**：在单机内存里先读后写配合线程锁没问题，但一旦跨进程访问 Redis，`GET` 和 `SET` 之间存在网络往返窗口（约 $0.3\\sim 2\\,\\text{ms}$），并发请求会同时读到同一份旧余量。\n"
            "2. **正确改法**：用 Redis `EVAL` 把“读取上次状态 → 计算时间差补桶 → 判断是否够扣 → 写回新余量”包进同一个 **Lua 原子脚本**。\n\n"
            "你可以继续框选上面回答里的 **「Lua 原子脚本」** 开启**三级对话**追问耗时细节，或者直接点击下方按钮折叠批注 / 合流改写主文。"
        )
        return reasoning, body

    # Root main-thread demo answer (rich Markdown + LaTeX formula + code block + document citations!)
    reasoning = (
        "先明确分布式网关限流的吞吐与突发容忍需求，给出惰性令牌桶数学模型、参考实现及渐进式演进路线。"
    )
    body = (
        "## 分布式网关限流器设计方案（惰性令牌桶）\n\n"
        f"结合高并发网关对**短时突发容忍**与**低内存占用**的要求 {cite_hint}，推荐采用基于时间戳惰性计算的令牌桶（Lazy Token Bucket）架构：\n\n"
        "### 1. 令牌状态更新数学模型\n\n"
        "每次请求到达时刻 $t_{\\text{now}}$，无需后台定时器，直接按距上次更新时间 $t_{\\text{last}}$ 的间隔惰性补充令牌：\n\n"
        "$$T_{\\text{new}} = \\min\\!\\big(B,\\; T_{\\text{last}} + (t_{\\text{now}} - t_{\\text{last}}) \\cdot r\\big)$$\n\n"
        "当 $T_{\\text{new}} \\ge 1$ 时放行请求并令 $T \\leftarrow T_{\\text{new}} - 1$；否则返回 `HTTP 429` 及退避等待时间 $\\Delta t_{\\text{wait}} = (1 - T_{\\text{new}}) / r$。\n\n"
        "### 2. Redis 核心扣减逻辑（初版草案）\n\n"
        "在网关中间件 `[rate_limiter.py 第12-28行]` 中，按用户维度 Key 读取并更新桶余额：\n\n"
        "```python\n"
        "def allow_request(redis_cli, key: str, rate: float, capacity: int, now: float) -> bool:\n"
        "    # 先从 Redis 读取上次剩余令牌与更新时间，再在业务层计算并写回\n"
        "    state = redis_cli.hgetall(key)\n"
        "    tokens = float(state.get('tokens', capacity))\n"
        "    last_ts = float(state.get('ts', now))\n"
        "    tokens = min(capacity, tokens + max(0.0, now - last_ts) * rate)\n"
        "    if tokens < 1.0:\n"
        "        return False\n"
        "    redis_cli.hset(key, mapping={'tokens': tokens - 1.0, 'ts': now})\n"
        "    return True\n"
        "```\n\n"
        "### 3. 容灾与降级策略\n\n"
        "- **故障降级**：当 Redis 探活超时（`> 15ms`）时，自动回退为进程内本地滑动窗口限流（配额按实例数 $N$ 均分为 $r / N$），避免限流组件成为单点故障 `[architecture_spec.md 第2节·容灾降级]`。"
    )
    return reasoning, body


def synthesize_demo_patch(anchor_quote: str, branch_messages: list[dict[str, Any]]) -> dict[str, str]:
    joined = ' '.join(m.get('content', '') for m in branch_messages).lower()
    if any(k in anchor_quote.lower() or k in joined for k in ('hgetall', 'hset', 'get', 'set', 'lua', '原子', 'race', '竞态')):
        if 'def allow_request' in anchor_quote or 'redis_cli' in anchor_quote:
            replacement = (
                "def allow_request(redis_cli, key: str, rate: float, capacity: int, now_ms: int) -> bool:\n"
                "    # 经文内分支修订：改用 Redis Lua 脚本在服务端单步原子完成补桶与扣减，消除并发竞态\n"
                "    lua = \"\"\"\n"
                "    local data = redis.call('HMGET', KEYS[1], 'tokens', 'ts')\n"
                "    local cap, r, now = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])\n"
                "    local tokens = tonumber(data[1]) or cap\n"
                "    local last = tonumber(data[2]) or now\n"
                "    tokens = math.min(cap, tokens + math.max(0, now - last) * r)\n"
                "    if tokens < 1 then return 0 end\n"
                "    redis.call('HMSET', KEYS[1], 'tokens', tokens - 1, 'ts', now)\n"
                "    return 1\n"
                "    \"\"\"\n"
                "    return bool(redis_cli.eval(lua, 1, key, capacity, rate, now_ms))"
            )
        else:
            replacement = (
                f"{anchor_quote.rstrip()}（已修订：改为通过 Redis `EVAL` 执行原子 Lua 脚本一次性完成时间窗补桶与扣减，避免多实例并发竞态）"
            )
        summary = "将 Redis 先读后写（GET→SET）非原子限流逻辑修订为单次 EVAL Lua 原子脚本，消除并发竞态。"
        note = "注意：跨进程 GET→SET 非原子，高并发下须改用 Redis Lua 脚本保证原子扣减"
        return {'replacement': replacement, 'summary': summary, 'annotation': note}

    last_asst = next((m['content'] for m in reversed(branch_messages) if m['role'] == 'assistant' and m['content'].strip()), '')
    clean_conclusion = re.sub(r'[#*`>\n]+', ' ', last_asst).strip()
    short_note = (clean_conclusion[:46] + '…') if len(clean_conclusion) > 46 else (clean_conclusion or '已通过文内分支补充细节说明')
    replacement = f"{anchor_quote.rstrip()}（补充限定：{clean_conclusion[:88]}）"
    summary = f"针对「{anchor_quote[:24]}」合流补充了分支澄清条件。"
    return {'replacement': replacement, 'summary': summary, 'annotation': short_note}


def compile_distilled_markdown(
    root_convo: dict[str, Any],
    root_messages: list[dict[str, Any]],
    tree_nodes: list[dict[str, Any]],
    documents: list[dict[str, Any]],
    metrics: dict[str, Any],
) -> str:
    lines = [
        f"# 探索收束纪要：{root_convo['title']}",
        "",
        f"- **导出时间**：{time.strftime('%Y-%m-%d %H:%M:%S')}",
        f"- **分支深度与数量**：共 {metrics['branch_count']} 个文内分支（最大深度 L{metrics['max_depth']}，已折叠批注 {metrics['annotated_count']} 处，已合流修订 {metrics['merged_count']} 处）",
        f"- **Harness 上下文净化收益**：隔离支线噪音 {metrics['isolated_branch_chars']} 字符，主线净荷节省 **{metrics['saved_percent']}%**",
    ]
    if documents:
        lines.append(f"- **关联多源材料**：{', '.join(d['filename'] for d in documents)}")
    lines.extend(["", "---", "", "## 一、主线核心问答（含已合流局部修订）", ""])

    turn_no = 0
    for m in root_messages:
        if m['role'] == 'user':
            turn_no += 1
            lines.extend([f"### Q{turn_no}. {m['content'].strip() or '[图片提问]'}", ""])
        elif m['role'] == 'assistant' and m.get('content', '').strip():
            lines.extend([m['content'].strip(), ""])

    lines.extend(["---", "", "## 二、文内分支深挖与批注精华", ""])
    if not tree_nodes:
        lines.append("- 本会话暂未创建文内分支。")
    else:
        for node in tree_nodes:
            indent = "  " * max(0, int(node.get('depth', 1)) - 1)
            state_tag = (
                "🔀 已合流修订主文"
                if node.get('resolution_state') == 'merged'
                else "📌 已折叠行内批注"
                if node.get('resolution_state') == 'annotated'
                else "💬 探索分支"
            )
            quote_preview = re.sub(r'\s+', ' ', node.get('quote', '')).strip()[:80]
            lines.append(f"{indent}- **[L{node.get('depth', 1)} · {state_tag}] {node.get('first_question') or node.get('title')}**")
            lines.append(f"{indent}  - 锚定片段：*“{quote_preview}”*")
            if node.get('resolution_note'):
                lines.append(f"{indent}  - 提炼结论：{node['resolution_note']}")
            elif node.get('latest_answer_preview'):
                lines.append(f"{indent}  - 分支要点：{node['latest_answer_preview']}")

    lines.append("")
    return "\n".join(lines)
