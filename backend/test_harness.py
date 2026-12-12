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

    def test_demo_seed_tertiary_branching_annotation_diff_merge_undo_and_distill(self):
        seeded = self.client.post('/api/demo/seed').json()
        root_id = seeded['id']
        conv = self.client.get(f'/api/conversations/{root_id}').json()
        self.assertEqual(len(conv['documents']), 2)
        self.assertGreaterEqual(conv['harness_metrics']['max_depth'], 2)
        self.assertGreater(conv['harness_metrics']['saved_percent'], 0)

        # Find existing L2 (tertiary!) branch and verify 3rd-level branch creation from L2 -> L3
        l2_node = next(n for n in conv['tree'] if n['depth'] == 2)
        l2_conv = self.client.get(f"/api/conversations/{l2_node['id']}").json()
        self.assertEqual(len(l2_conv['ancestors']), 3)  # Root -> L1 -> L2
        l2_asst = next(m for m in l2_conv['messages'] if m['role'] == 'assistant')

        l3_branch = self.client.post(
            f"/api/conversations/{l2_node['id']}/branches",
            json={'source_message_id': l2_asst['id'], 'start_offset': 0, 'end_offset': 6, 'quote': '开销实测', 'coordinate_type': 'rendered'},
        )
        self.assertEqual(l3_branch.status_code, 200, l3_branch.text)
        self.assertEqual(l3_branch.json()['depth'], 3)
        l3_id = l3_branch.json()['id']

        msg_res = self.client.post(f'/api/conversations/{l3_id}/messages', json={'content': '继续问三级深度细节'})
        self.assertEqual(msg_res.status_code, 200)

        # Test selective diff patch proposal, apply, and undo on L1 critic branch
        l1_critic = next(n for n in conv['tree'] if n['depth'] == 1 and n['branch_kind'] == 'critic')
        proposal = self.client.post(f"/api/branches/{l1_critic['id']}/propose-patch").json()
        self.assertIn('Lua', proposal['proposed_text'])

        applied = self.client.post(
            f"/api/branches/{l1_critic['id']}/apply-patch",
            json={'proposed_text': proposal['proposed_text'], 'summary': proposal['summary']},
        ).json()
        self.assertTrue(applied['ok'])

        updated_root = self.client.get(f'/api/conversations/{root_id}').json()
        root_asst = next(m for m in updated_root['messages'] if m['role'] == 'assistant')
        self.assertIn('Lua', root_asst['content'])
        self.assertEqual(len(root_asst['revisions']), 1)

        # Distill session markdown includes merged conclusion & branches
        distilled = self.client.get(f'/api/conversations/{root_id}/distill').json()
        self.assertIn('探索收束纪要', distilled['markdown'])
        self.assertIn('已合流修订主文', distilled['markdown'])

        # Undo revision restores original text
        undo = self.client.post(f"/api/revisions/{applied['revision_id']}/undo").json()
        self.assertTrue(undo['ok'])
        restored_root = self.client.get(f'/api/conversations/{root_id}').json()
        restored_asst = next(m for m in restored_root['messages'] if m['role'] == 'assistant')
        self.assertEqual(len(restored_asst['revisions']), 0)
        self.assertIn(proposal['old_quote'], restored_asst['content'])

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
