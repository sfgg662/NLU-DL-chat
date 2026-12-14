import io
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app import main
from backend.app.harness import retrieve_chunks_hybrid


def make_docx_bytes(paragraphs: list[str]) -> bytes:
    buf = io.BytesIO()
    body_xml = ''.join(f'<w:p><w:r><w:t>{p}</w:t></w:r></w:p>' for p in paragraphs)
    doc_xml = f'<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body_xml}</w:body></w:document>'
    with zipfile.ZipFile(buf, 'w') as zf:
        zf.writestr('word/document.xml', doc_xml)
    return buf.getvalue()


class HarnessTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original_db, self.original_config = main.DB, main.CONFIG
        main.DB = Path(self.temp.name) / 'test.sqlite3'
        main.CONFIG = Path(self.temp.name) / 'settings.json'
        with main.db() as c:
            main.ensure_schema(c)
        self.client = TestClient(main.app)

    def tearDown(self):
        main.DB, main.CONFIG = self.original_db, self.original_config
        self.temp.cleanup()

    def test_multi_format_uploads_and_slices_and_bilingual_retrieval(self):
        root = self.client.post('/api/conversations').json()['id']
        py_res = self.client.post(
            '/api/documents',
            data={'root_id': root},
            files={'file': ('limiter.py', io.BytesIO(b'def check():\n    # atomic token bucket\n    return True\n'), 'text/x-python')},
        )
        self.assertEqual(py_res.status_code, 200, py_res.text)
        self.assertEqual(py_res.json()['doc_type'], 'code')

        md_res = self.client.post(
            '/api/documents',
            data={'root_id': root},
            files={'file': ('spec.md', io.BytesIO('# 架构设计\n\n使用 Redis Lua 脚本保证原子性。'.encode('utf-8')), 'text/markdown')},
        )
        self.assertEqual(md_res.status_code, 200, md_res.text)

        docx_bytes = make_docx_bytes(['第一章 系统目标', '支持分布式网关高并发限流。'])
        docx_res = self.client.post(
            '/api/documents',
            data={'root_id': root},
            files={'file': ('plan.docx', io.BytesIO(docx_bytes), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')},
        )
        self.assertEqual(docx_res.status_code, 200, docx_res.text)

        slices = self.client.get(f"/api/documents/{py_res.json()['id']}/slices").json()
        self.assertEqual(slices['document']['filename'], 'limiter.py')
        self.assertIn('atomic token bucket', slices['slices'][0]['text'])

        # Bilingual retrieval: Chinese query matches English "positional encoding" chunk over filler chunks
        chunks = [
            {'id': f'noise-{i}', 'document_id': 'd1', 'filename': 'paper.pdf', 'page': i + 1, 'locator': f'第{i+1}页', 'text': 'Filler paragraph ' * 95}
            for i in range(26)
        ]
        chunks.append({
            'id': 'target',
            'document_id': 'd1',
            'filename': 'paper.pdf',
            'page': 6,
            'locator': '第6页',
            'text': 'We inject sinusoidal positional encoding at the bottom of encoder stacks.',
        })
        prompt, meta = retrieve_chunks_hybrid(chunks, '论文里的位置编码是怎么设计的？', budget=12000)
        self.assertIn('sinusoidal positional encoding', prompt)
        self.assertIn('positional', meta['expanded_terms'])

    def test_mandatory_auth_and_openrouter_oauth_exchange(self):
        initial = self.client.get('/api/settings').json()
        self.assertFalse(initial['is_configured'])
        self.assertNotIn('demo', [p['protocol'] for p in initial['presets']])

        # Demo protocol is rejected
        bad = self.client.put('/api/settings', json={'protocol': 'demo', 'model': 'x'})
        self.assertEqual(bad.status_code, 400)

        # Non-ASCII API key (e.g. accidentally pasted Chinese prompt) is rejected cleanly
        bad_key = self.client.put('/api/settings', json={'protocol': 'responses', 'model': 'deepseek-flash', 'api_key': '请搜索一下论文'})
        self.assertEqual(bad_key.status_code, 400)
        self.assertIn('API Key 格式无效', bad_key.json()['detail'])

        # Sending message without API key is strictly rejected
        root = self.client.post('/api/conversations').json()['id']
        blocked = self.client.post(f'/api/conversations/{root}/messages', json={'content': 'hello'})
        self.assertEqual(blocked.status_code, 400)

        # OpenRouter official OAuth PKCE exchange configures real chat_completions provider
        with patch.object(main, 'exchange_openrouter_code', return_value='sk-or-v1-testkey123'):
            ex = self.client.post('/api/auth/openrouter/exchange', json={'code': 'auth-code-1', 'code_verifier': 'verifier-1'})
            self.assertEqual(ex.status_code, 200, ex.text)
            data = ex.json()
            self.assertTrue(data['is_configured'])
            self.assertTrue(data['has_api_key'])
            self.assertEqual(data['protocol'], 'chat_completions')
            self.assertEqual(data['base_url'], 'https://openrouter.ai/api/v1')

    def test_provider_profiles_isolate_keys_and_preserve_legacy_settings(self):
        main.CONFIG.write_text(json.dumps({'base_url': 'https://api.deepseek.com', 'model': 'deepseek-flash', 'protocol': 'responses', 'api_key': 'deepseek-secret'}), encoding='utf-8')
        current = self.client.get('/api/settings').json()
        self.assertEqual(current['provider'], 'deepseek')
        self.assertTrue(current['has_api_key'])
        other = self.client.get('/api/settings?provider=openai').json()
        self.assertFalse(other['has_api_key'])
        no_key_test = self.client.post('/api/settings/test', json={'provider': 'openai', 'model': 'gpt-test'})
        self.assertEqual(no_key_test.status_code, 400)
        saved = self.client.put('/api/settings', json={'provider': 'openai', 'model': 'gpt-test', 'api_key': 'openai-secret'}).json()
        self.assertEqual(saved['provider'], 'openai')
        self.assertEqual(main.settings('deepseek')['api_key'], 'deepseek-secret')
        self.assertEqual(main.settings('openai')['api_key'], 'openai-secret')
        self.client.put('/api/settings', json={'provider': 'deepseek', 'model': 'deepseek-flash', 'base_url': 'https://api.deepseek.com', 'api_key': ''})
        self.assertEqual(main.settings()['api_key'], 'deepseek-secret')
        self.client.delete('/api/settings/api-key?provider=openai')
        self.assertEqual(main.settings()['api_key'], 'deepseek-secret')
        self.assertNotIn('api_key', main.settings('openai'))
        with patch.object(main, 'exchange_openrouter_code', return_value='router-secret'):
            self.client.post('/api/auth/openrouter/exchange', json={'code': 'code', 'code_verifier': 'verifier'})
        self.assertEqual(main.settings()['api_key'], 'router-secret')
        self.assertEqual(main.settings('deepseek')['api_key'], 'deepseek-secret')

    def test_glm_and_qwen_profiles_are_independent(self):
        providers = [
            ('glm', 'https://open.bigmodel.cn/api/paas/v4', 'glm-5.4', 'glm-secret'),
            ('qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus', 'qwen-secret'),
        ]
        for provider, url, model, key in providers:
            self.assertFalse(self.client.get(f'/api/settings?provider={provider}').json()['has_api_key'])
            result = self.client.put('/api/settings', json={'provider': provider, 'base_url': url, 'model': model, 'protocol': 'chat_completions', 'api_key': key})
            self.assertEqual(result.status_code, 200)
            self.assertEqual(main.settings(provider)['api_key'], key)
            self.assertEqual(main.infer_provider({'base_url': url}), provider)
        self.client.delete('/api/settings/api-key?provider=glm')
        self.assertNotIn('api_key', main.settings('glm'))
        self.assertEqual(main.settings('qwen')['api_key'], 'qwen-secret')

    def test_tertiary_branching_annotation_diff_merge_undo_and_distill(self):
        self.client.put(
            '/api/settings',
            json={'protocol': 'chat_completions', 'model': 'deepseek-chat', 'base_url': 'https://api.deepseek.com/v1', 'api_key': 'sk-test'},
        )
        root_id = self.client.post('/api/conversations').json()['id']

        class FakeCompletions:
            def create(self, **kwargs):
                if kwargs.get('stream'):
                    text = '先从 Redis 读取再写回，随后可用 Lua 原子脚本避免竞态。'
                    return iter([SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content=text))])])
                payload = json.dumps({'proposed_text': '改为 Redis EVAL Lua 原子脚本执行', 'summary': '改用 Lua 消除并发竞态'}, ensure_ascii=False)
                return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=payload))])

        fake_sdk = SimpleNamespace(chat=SimpleNamespace(completions=FakeCompletions()))
        with patch.object(main, 'client', return_value=fake_sdk), patch.object(main, 'start_title_generation'):
            self.client.post(f'/api/conversations/{root_id}/messages', json={'content': '设计限流器'})
            root_conv = self.client.get(f'/api/conversations/{root_id}').json()
            root_asst = next(m for m in root_conv['messages'] if m['role'] == 'assistant')

            # Create L1 branch
            l1 = self.client.post(
                f'/api/conversations/{root_id}/branches',
                json={'source_message_id': root_asst['id'], 'start_offset': 0, 'end_offset': 12, 'quote': '先从 Redis 读取再写回', 'coordinate_type': 'rendered', 'branch_kind': 'critic'},
            ).json()
            self.assertEqual(l1['depth'], 1)
            self.client.post(f"/api/conversations/{l1['id']}/messages", json={'content': '高并发有问题吗', 'use_critic': True})
            l1_conv = self.client.get(f"/api/conversations/{l1['id']}").json()
            l1_asst = next(m for m in l1_conv['messages'] if m['role'] == 'assistant')

            # Create L2 (tertiary) branch on L1 reply
            l2 = self.client.post(
                f"/api/conversations/{l1['id']}/branches",
                json={'source_message_id': l1_asst['id'], 'start_offset': 0, 'end_offset': 6, 'quote': 'Lua 原子脚本', 'coordinate_type': 'rendered'},
            ).json()
            self.assertEqual(l2['depth'], 2)
            self.client.post(f"/api/conversations/{l2['id']}/messages", json={'content': 'Lua 耗时多少'})
            l2_conv = self.client.get(f"/api/conversations/{l2['id']}").json()
            self.assertEqual(len(l2_conv['ancestors']), 3)
            l2_asst = next(m for m in l2_conv['messages'] if m['role'] == 'assistant')

            # Create L3 branch on L2 reply & fold as annotation
            l3 = self.client.post(
                f"/api/conversations/{l2['id']}/branches",
                json={'source_message_id': l2_asst['id'], 'start_offset': 0, 'end_offset': 4, 'quote': '原子脚本', 'coordinate_type': 'rendered'},
            ).json()
            self.assertEqual(l3['depth'], 3)
            self.client.post(f"/api/conversations/{l3['id']}/messages", json={'content': '继续深挖'})
            ann = self.client.post(f"/api/branches/{l3['id']}/annotate", json={'note': ''}).json()
            self.assertEqual(ann['resolution_state'], 'annotated')

            # Toggle explicit branch memory into main-thread context
            mem_on = self.client.patch(f"/api/branches/{l2['id']}/memory", json={'include_in_main': True}).json()
            self.assertTrue(mem_on['include_in_main'])
            with main.db() as c:
                ctx_with_mem, _ = main.build_context(c, main.convo(c, root_id), '继续主线')
            self.assertTrue(any('已纳入主对话参考' in str(m.get('content', '')) for m in ctx_with_mem))
            mem_off = self.client.patch(f"/api/branches/{l2['id']}/memory", json={'include_in_main': False}).json()
            self.assertFalse(mem_off['include_in_main'])

            # Propose & apply selective diff patch on L1 -> root
            proposal = self.client.post(f"/api/branches/{l1['id']}/propose-patch").json()
            self.assertIn('Lua', proposal['proposed_text'])
            applied = self.client.post(
                f"/api/branches/{l1['id']}/apply-patch",
                json={'proposed_text': proposal['proposed_text'], 'summary': proposal['summary']},
            ).json()
            self.assertTrue(applied['ok'])

            updated_root = self.client.get(f'/api/conversations/{root_id}').json()
            updated_asst = next(m for m in updated_root['messages'] if m['role'] == 'assistant')
            self.assertIn('改为 Redis EVAL Lua 原子脚本执行', updated_asst['content'])
            self.assertEqual(len(updated_asst['revisions']), 1)

            # Distill markdown
            distilled = self.client.get(f'/api/conversations/{root_id}/distill').json()
            self.assertTrue(distilled['markdown'].startswith('### Q1.'))
            self.assertIn('改为 Redis EVAL Lua 原子脚本执行', distilled['markdown'])
            self.assertNotIn('文内问答与批注', distilled['markdown'])

            # Undo revision restores original text
            undo = self.client.post(f"/api/revisions/{applied['revision_id']}/undo").json()
            self.assertTrue(undo['ok'])
            restored_root = self.client.get(f'/api/conversations/{root_id}').json()
            restored_asst = next(m for m in restored_root['messages'] if m['role'] == 'assistant')
            self.assertEqual(len(restored_asst['revisions']), 0)
            self.assertIn('先从 Redis 读取再写回', restored_asst['content'])

    def test_chat_completions_protocol_and_ollama_keyless_routing(self):
        # Ollama loopback does not require an API key
        self.client.put(
            '/api/settings',
            json={
                'protocol': 'chat_completions',
                'model': 'qwen2.5:14b',
                'fast_model': 'qwen2.5:7b',
                'reviewer_model': 'deepseek-v3',
                'base_url': 'http://127.0.0.1:11434/v1',
                'api_key': '',
            },
        )
        root = self.client.post('/api/conversations').json()['id']
        recorded_models = []

        class FakeCompletions:
            def create(self, **kwargs):
                recorded_models.append(kwargs['model'])
                chunk = SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content='推演', content='Chat协议回复'))])
                return iter([chunk])

        fake_sdk = SimpleNamespace(chat=SimpleNamespace(completions=FakeCompletions()))
        with patch.object(main, 'client', return_value=fake_sdk), patch.object(main, 'start_title_generation'):
            res = self.client.post(f'/api/conversations/{root}/messages', json={'content': '主线大问题', 'reasoning': True})
            self.assertIn('Chat协议回复', res.text)
            self.assertEqual(recorded_models[-1], 'qwen2.5:14b')

            asst_id = self.client.get(f'/api/conversations/{root}').json()['messages'][-1]['id']
            br = self.client.post(
                f'/api/conversations/{root}/branches',
                json={'source_message_id': asst_id, 'start_offset': 0, 'end_offset': 4, 'quote': 'Chat', 'coordinate_type': 'rendered'},
            ).json()['id']

            # Inline branch automatically routes to fast_model!
            self.client.post(f'/api/conversations/{br}/messages', json={'content': '快问小概念'})
            self.assertEqual(recorded_models[-1], 'qwen2.5:7b')

            # Critic button routes to reviewer_model!
            self.client.post(f'/api/conversations/{br}/messages', json={'content': '交叉挑刺', 'use_critic': True})
            self.assertEqual(recorded_models[-1], 'deepseek-v3')
