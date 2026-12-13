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
        'id': 'deepseek-responses',
        'name': 'DeepSeek',
        'subtitle': '推荐 deepseek-flash · Responses',
        'protocol': 'responses',
        'model': 'deepseek-flash',
        'fast_model': 'deepseek-flash',
        'reviewer_model': 'deepseek-flash',
        'base_url': 'https://api.deepseek.com',
        'requires_key': True,
        'key_url': 'https://platform.deepseek.com/api_keys',
    },
    {
        'id': 'deepseek-chat',
        'name': 'DeepSeek (Chat)',
        'subtitle': 'deepseek-reasoner / deepseek-chat',
        'protocol': 'chat_completions',
        'model': 'deepseek-reasoner',
        'fast_model': 'deepseek-chat',
        'reviewer_model': 'deepseek-chat',
        'base_url': 'https://api.deepseek.com/v1',
        'requires_key': True,
        'key_url': 'https://platform.deepseek.com/api_keys',
    },
    {
        'id': 'openai',
        'name': 'OpenAI',
        'subtitle': '官方接口 · GPT / o 系列',
        'protocol': 'responses',
        'model': 'gpt-4.1-mini',
        'fast_model': 'gpt-4.1-mini',
        'reviewer_model': 'gpt-4.1',
        'base_url': '',
        'requires_key': True,
        'key_url': 'https://platform.openai.com/api-keys',
    },
    {
        'id': 'openrouter',
        'name': 'OpenRouter',
        'subtitle': '支持官方入口登录 · 聚合多模型',
        'protocol': 'chat_completions',
        'model': 'openai/gpt-4.1-mini',
        'fast_model': 'openai/gpt-4.1-mini',
        'reviewer_model': 'anthropic/claude-3.7-sonnet',
        'base_url': 'https://openrouter.ai/api/v1',
        'requires_key': True,
        'supports_oauth': True,
        'key_url': 'https://openrouter.ai/keys',
    },
    {
        'id': 'compatible',
        'name': '通义 / 硅基 / Kimi',
        'subtitle': 'OpenAI 兼容 Chat (/v1)',
        'protocol': 'chat_completions',
        'model': 'Qwen/Qwen2.5-72B-Instruct',
        'fast_model': 'Qwen/Qwen2.5-7B-Instruct',
        'reviewer_model': 'Qwen/Qwen2.5-72B-Instruct',
        'base_url': 'https://api.siliconflow.cn/v1',
        'requires_key': True,
        'key_url': 'https://cloud.siliconflow.cn/account/ak',
    },
    {
        'id': 'ollama',
        'name': '本机 Ollama',
        'subtitle': '本地 127.0.0.1:11434/v1',
        'protocol': 'chat_completions',
        'model': 'qwen2.5:7b',
        'fast_model': 'qwen2.5:7b',
        'reviewer_model': 'qwen2.5:7b',
        'base_url': 'http://127.0.0.1:11434/v1',
        'requires_key': False,
        'key_url': '',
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


def summarize_branch_fallback(anchor_quote: str, branch_messages: list[dict[str, Any]]) -> dict[str, str]:
    last_asst = next((m['content'] for m in reversed(branch_messages) if m['role'] == 'assistant' and m['content'].strip()), '')
    clean_conclusion = re.sub(r'[#*`>\n]+', ' ', last_asst).strip()
    short_note = (clean_conclusion[:56] + '…') if len(clean_conclusion) > 56 else (clean_conclusion or '已通过文内分支补充说明')
    replacement = f"{anchor_quote.rstrip()}（补充：{clean_conclusion[:120]}）" if clean_conclusion else anchor_quote
    summary = f"针对「{anchor_quote[:24]}」合流补充了分支结论。"
    return {'replacement': replacement, 'summary': summary, 'annotation': short_note}


def compile_distilled_markdown(
    root_convo: dict[str, Any],
    root_messages: list[dict[str, Any]],
    tree_nodes: list[dict[str, Any]],
    documents: list[dict[str, Any]],
    metrics: dict[str, Any],
) -> str:
    lines = [
        f"# 探索纪要：{root_convo['title']}",
        "",
        f"- **导出时间**：{time.strftime('%Y-%m-%d %H:%M:%S')}",
        f"- **分支概览**：共 {metrics['branch_count']} 个文内分支（最深 L{metrics['max_depth']}，行内批注 {metrics['annotated_count']} 处，局部修订 {metrics['merged_count']} 处）",
        f"- **上下文隔离**：已隔离支线 {metrics['isolated_branch_chars']} 字符，主线净荷减少 **{metrics['saved_percent']}%**",
    ]
    if documents:
        lines.append(f"- **关联文档**：{', '.join(d['filename'] for d in documents)}")
    lines.extend(["", "---", "", "## 一、主线问答", ""])

    turn_no = 0
    for m in root_messages:
        if m['role'] == 'user':
            turn_no += 1
            lines.extend([f"### Q{turn_no}. {m['content'].strip() or '[图片提问]'}", ""])
        elif m['role'] == 'assistant' and m.get('content', '').strip():
            lines.extend([m['content'].strip(), ""])

    lines.extend(["---", "", "## 二、文内分支与批注", ""])
    if not tree_nodes:
        lines.append("- 本会话暂未创建文内分支。")
    else:
        for node in tree_nodes:
            indent = "  " * max(0, int(node.get('depth', 1)) - 1)
            state_tag = (
                "已合流修订"
                if node.get('resolution_state') == 'merged'
                else "行内批注"
                if node.get('resolution_state') == 'annotated'
                else "文内分支"
            )
            quote_preview = re.sub(r'\s+', ' ', node.get('quote', '')).strip()[:80]
            lines.append(f"{indent}- **[L{node.get('depth', 1)} · {state_tag}] {node.get('first_question') or node.get('title')}**")
            lines.append(f"{indent}  - 锚定片段：*“{quote_preview}”*")
            if node.get('resolution_note'):
                lines.append(f"{indent}  - 结论：{node['resolution_note']}")
            elif node.get('latest_answer_preview'):
                lines.append(f"{indent}  - 摘要：{node['latest_answer_preview']}")

    lines.append("")
    return "\n".join(lines)
