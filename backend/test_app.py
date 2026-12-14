import base64
import io
import json
import tempfile
import unittest
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch

import fitz
from fastapi.testclient import TestClient

from backend.app import main


class Event:
    type = 'response.output_text.delta'
    delta = '示例 😀 answer'

class ReasoningEvent:
    type = 'response.reasoning_summary_text.delta'
    delta = '思考摘要'

class DeepSeekReasoningEvent:
    type = 'response.reasoning_text.delta'
    delta = 'DeepSeek 思考过程'

class Stream:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def __iter__(self): return iter([ReasoningEvent(), Event()])
    def get_final_response(self): return type('Response', (), {'output': []})()


class FakeClient:
    responses = type('Responses', (), {'create': lambda self, **kwargs: Stream()})()


class AppTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original_db, self.original_config = main.DB, main.CONFIG
        main.DB = Path(self.temp.name) / 'test.sqlite3'
        main.CONFIG = Path(self.temp.name) / 'settings.json'
        import sqlite3
        source, target = sqlite3.connect(self.original_db), sqlite3.connect(main.DB)
        try:
            source.backup(target)
        finally:
            source.close(); target.close()
        self.title_patcher = patch.object(main, 'start_title_generation')
        self.title_mock = self.title_patcher.start()
        self.client = TestClient(main.app)

    def tearDown(self):
        self.title_patcher.stop()
        main.DB, main.CONFIG = self.original_db, self.original_config
        self.temp.cleanup()

    def test_glm_search_reasoning_images_and_document_context(self):
        self.client.put('/api/settings', json={'provider': 'glm', 'protocol': 'chat_completions', 'model': 'glm-5.4', 'base_url': 'https://open.bigmodel.cn/api/paas/v4', 'api_key': 'glm-test'})
        root = self.client.post('/api/conversations').json()['id']
        document = self.client.post('/api/documents', data={'root_id': root}, files={'file': ('notes.txt', b'GlmSearchKeyword research evidence', 'text/plain')})
        self.assertEqual(document.status_code, 200)
        calls = []
        class Completions:
            def create(self, **kwargs):
                calls.append(kwargs)
                return iter([
                    SimpleNamespace(choices=[], web_search=[{'link': 'https://example.com/source'}]),
                    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content='分析过程', content=None))]),
                    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content=None, content='回答内容'))]),
                ])
        fake = SimpleNamespace(chat=SimpleNamespace(completions=Completions()))
        pixmap = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 2, 2), 0)
        png = pixmap.tobytes('png')
        with patch.object(main, 'client', return_value=fake):
            response = self.client.post(f'/api/conversations/{root}/messages-with-images', data={'content': 'GlmSearchKeyword', 'search': 'true', 'reasoning': 'true'}, files={'images': ('test.png', io.BytesIO(png), 'image/png')})
            self.assertEqual(response.status_code, 200)
            self.assertIn('分析过程', response.text)
            self.assertIn('https://example.com/source', response.text)
            self.assertIn('tool_event', response.text)
            request = calls[-1]
            self.assertEqual(request['extra_body']['thinking']['type'], 'enabled')
            self.assertEqual(request['extra_body']['tools'][0]['type'], 'web_search')
            self.assertTrue(any('GlmSearchKeyword research evidence' in str(m['content']) for m in request['messages']))
            self.assertTrue(any(isinstance(m['content'], list) and any(p['type'] == 'image_url' for p in m['content']) for m in request['messages']))
            response = self.client.post(f'/api/conversations/{root}/messages', json={'content': '不展示思考', 'reasoning': False})
            self.assertEqual(calls[-1]['extra_body']['thinking']['type'], 'enabled')
            self.assertNotIn('分析过程', response.text)
            self.assertNotIn('tools', calls[-1]['extra_body'])
        self.assertFalse(main.supports_images('glm-5.3'))
        self.assertTrue(main.supports_images('glm-5.3-flash'))
        self.assertEqual(main.glm_thinking_options('glm-4.7', False)['type'], 'disabled')

    def test_qwen_search_thinking_images_and_document_context(self):
        self.client.put('/api/settings', json={'provider': 'qwen', 'protocol': 'chat_completions', 'model': 'qwen3.7-plus', 'base_url': 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'api_key': 'qwen-test'})
        root = self.client.post('/api/conversations').json()['id']
        doc = self.client.post('/api/documents', data={'root_id': root}, files={'file': ('notes.txt', b'QwenKeyword example document evidence', 'text/plain')})
        self.assertEqual(doc.status_code, 200)
        calls = []
        class Completions:
            def create(self, **kwargs):
                calls.append(kwargs)
                return iter([
                    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content='思考片段', content=None))]),
                    SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content=None, content='回答内容'))]),
                    SimpleNamespace(choices=[], usage={'x_tools': {'search': {'count': 1}}}),
                ])
        fake = SimpleNamespace(chat=SimpleNamespace(completions=Completions()))
        pixmap = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 2, 2), 0)
        with patch.object(main, 'client', return_value=fake):
            response = self.client.post(f'/api/conversations/{root}/messages-with-images', data={'content': 'QwenKeyword', 'search': 'true', 'reasoning': 'true'}, files={'images': ('test.png', io.BytesIO(pixmap.tobytes('png')), 'image/png')})
            self.assertEqual(response.status_code, 200)
            self.assertIn('思考片段', response.text)
            self.assertIn('qwen-web-search', response.text)
            self.assertNotIn('参考来源', response.text)
            request = calls[-1]
            self.assertEqual(request['extra_body'], {'enable_thinking': True, 'enable_search': True, 'include_tool_usage': True})
            self.assertEqual(request['stream_options'], {'include_usage': True})
            self.assertTrue(any('QwenKeyword example document evidence' in str(m['content']) for m in request['messages']))
            self.assertTrue(any(isinstance(m['content'], list) and any(p['type'] == 'image_url' for p in m['content']) for m in request['messages']))
            response = self.client.post(f'/api/conversations/{root}/messages', json={'content': '不搜索', 'reasoning': False})
            self.assertEqual(calls[-1]['extra_body'], {'enable_thinking': False})
            self.assertNotIn('qwen-web-search', response.text)
            self.assertNotIn('思考片段', response.text)
        self.assertTrue(main.supports_images('qwen3.7-plus'))
        self.assertFalse(main.supports_images('qwen-plus'))
        self.assertTrue(main.qwen_supports_thinking('qwen-plus'))
        self.assertFalse(main.qwen_supports_thinking('qwen-max'))

    def test_settings_branches_navigation_and_pdf(self):
        client = self.client
        self.assertTrue(client.put('/api/settings', json={'model':'fake','api_key':'secret'}).json()['has_api_key'])
        self.assertNotIn('secret', client.get('/api/settings').text)
        self.assertEqual(client.get('/api/settings').json()['api_key_length'], 6)
        root = client.post('/api/conversations').json()['id']
        pdf = fitz.open(); page = pdf.new_page(); page.insert_text((72,72), 'Research about language models')
        content = pdf.tobytes(); pdf.close()
        response = client.post('/api/documents', data={'root_id':root}, files={'file':('paper.pdf', io.BytesIO(content), 'application/pdf')})
        self.assertEqual(response.status_code, 200, response.text)
        with patch.object(main, 'client', return_value=FakeClient()):
            response = client.post(f'/api/conversations/{root}/messages', json={'content':'language models', 'reasoning': True})
            self.assertIn('示例', response.text)
            self.assertIn('思考摘要', response.text)
            messages = client.get(f'/api/conversations/{root}').json()['messages']
            answer = messages[-1]
            self.assertEqual(answer['reasoning'], '思考摘要')
            self.assertEqual(answer['reasoning_kind'], 'summary')
            # Emoji occupies two UTF-16 code units in a browser.
            payload = {'source_message_id':answer['id'], 'start_offset':3, 'end_offset':5, 'quote':'😀'}
            child = client.post(f'/api/conversations/{root}/branches', json=payload)
            self.assertEqual(child.status_code, 200, child.text)
            branch_id = child.json()['id']
            client.post(f'/api/conversations/{branch_id}/messages', json={'content':'Explain this'})
            nav = client.get(f'/api/conversations/{root}/navigation').json()
            self.assertEqual([x['content'] for x in nav], ['language models','Explain this'])
            self.assertEqual(nav[1]['conversation_id'], branch_id)
            rendered = client.post(f'/api/conversations/{root}/branches', json={'source_message_id':answer['id'], 'start_offset':0, 'end_offset':2, 'quote':'示例', 'coordinate_type':'rendered'})
            self.assertEqual(rendered.status_code, 200, rendered.text)
            self.assertEqual(len(client.get(f'/api/conversations/{root}').json()['messages']), 2)
        self.assertEqual(client.delete(f'/api/conversations/{root}').status_code, 200)
        self.assertEqual(client.get(f'/api/conversations/{branch_id}').status_code, 404)

    def test_deepseek_stream_and_reasoning_switch(self):
        client = self.client
        client.put('/api/settings', json={'model':'deepseek-flash','api_key':'secret'})
        root = client.post('/api/conversations').json()['id']
        calls = []
        class DeepSeekStream(Stream):
            def __iter__(self): return iter([DeepSeekReasoningEvent(), Event(), DeepSeekReasoningEvent()])
        class Responses:
            def create(self, **kwargs): calls.append(kwargs); return DeepSeekStream()
        fake = type('Client', (), {'responses': Responses()})()
        with patch.object(main, 'client', return_value=fake):
            response = client.post(f'/api/conversations/{root}/messages', json={'content':'hello','reasoning':True})
            self.assertIn('DeepSeek 思考过程', response.text)
            self.assertLess(response.text.rfind('"type": "reasoning"'), response.text.find('"type": "delta"'))
            self.assertIn('"type": "start"', response.text)
            result = client.get(f'/api/conversations/{root}').json()['messages'][-1]
            self.assertEqual(result['reasoning_kind'], 'content')
            self.assertEqual(result['reasoning'], 'DeepSeek 思考过程DeepSeek 思考过程')
            self.assertEqual(calls[-1]['reasoning'], {'effort':'high'})
            client.post(f'/api/conversations/{root}/messages', json={'content':'again','reasoning':False})
            self.assertEqual(calls[-1]['reasoning'], {'effort':'none'})

    def test_search_tools_and_citations(self):
        client = self.client
        client.put('/api/settings', json={'model':'deepseek-flash','api_key':'secret'})
        root = client.post('/api/conversations').json()['id']
        calls = []
        annotation = SimpleNamespace(url='https://example.com/article', title='Article')
        final = SimpleNamespace(output=[SimpleNamespace(type='message', content=[SimpleNamespace(annotations=[annotation])])])
        events = [SimpleNamespace(type='response.web_search_call.searching',output_index=0),
                  SimpleNamespace(type='response.output_item.done',output_index=0,item=SimpleNamespace(type='web_search_call',status='completed',action=SimpleNamespace(type='search',sources=[{},{}]))),
                  SimpleNamespace(type='response.output_text.annotation.added', annotation=annotation),
                  Event(), SimpleNamespace(type='response.completed', response=final)]
        class SearchStream(Stream):
            def __iter__(self): return iter(events)
        class Responses:
            def create(self, **kwargs): calls.append(kwargs); return SearchStream()
        fake = SimpleNamespace(responses=Responses())
        with patch.object(main, 'client', return_value=fake):
            response = client.post(f'/api/conversations/{root}/messages', json={'content':'搜索最新消息','search':True})
            self.assertEqual(calls[-1]['tools'], [{'type':'deepseek_web_search'}, {'type':'deepseek_read_url'}])
            self.assertIn('"type": "tool_event"', response.text)
            self.assertNotIn('search_status', response.text)
            self.assertIn('https://example.com/article', response.text)
            message = client.get(f'/api/conversations/{root}').json()['messages'][-1]
            self.assertEqual(message['content'].count('https://example.com/article'), 1)
            self.assertEqual(json.loads(message['tool_events'])[0]['count'], 2)
            self.assertEqual(json.loads(message['tool_events'])[0]['area'], 'body')
            client.post(f'/api/conversations/{root}/messages', json={'content':'不联网','search':False})
            self.assertNotIn('tools', calls[-1])
            client.put('/api/settings', json={'model':'gpt-4.1-mini','api_key':'secret'})
            client.post(f'/api/conversations/{root}/messages', json={'content':'search','search':True})
            self.assertEqual(calls[-1]['tools'], [{'type':'web_search'}])

    def test_pdf_generic_question_and_long_history(self):
        client = self.client
        root = client.post('/api/conversations').json()['id']
        pdf = fitz.open(); page = pdf.new_page(); page.insert_text((72,72), 'Paper about neural networks and experiments.')
        data = pdf.tobytes(); pdf.close()
        response = client.post('/api/documents', data={'root_id':root}, files={'file':('paper.pdf', io.BytesIO(data), 'application/pdf')})
        self.assertEqual(response.status_code, 200)
        with main.db() as c:
            c.execute('INSERT INTO messages(id,conversation_id,role,content) VALUES(?,?,?,?)', ('long',root,'user','x'*60000))
            c.execute('INSERT INTO messages(id,conversation_id,role,content) VALUES(?,?,?,?)', ('current',root,'user','阅读这份PDF，详细讲解内容'))
            context, truncated = main.build_context(c,main.convo(c,root),'阅读这份PDF，详细讲解内容')
        self.assertTrue(truncated)
        self.assertIn('Paper about neural networks',context[0]['content'])
        self.assertIn('paper.pdf 第1页',context[0]['content'])
        self.assertIn('已上传',context[0]['content'])
        self.assertEqual(context[-1]['content'], '阅读这份PDF，详细讲解内容')

    def test_long_pdf_fallback_marks_partial(self):
        root = self.client.post('/api/conversations').json()['id']
        with main.db() as c:
            c.execute('INSERT INTO documents VALUES(?,?,?,?)', ('doc',root,'long.pdf','ready'))
            for i in range(30):
                c.execute('INSERT INTO chunks VALUES(?,?,?,?)', (str(i),'doc',i+1,f'UNIQUEPAGE{i} '+('a'*1400)))
            text = main.document_context(c,root,'阅读这份PDF')
        self.assertIn('仅为部分摘录', text)
        self.assertIn('UNIQUEPAGE0', text)
        self.assertIn('UNIQUEPAGE29', text)

    def test_tool_activity_tracks_thinking_and_answer_phases(self):
        self.client.put('/api/settings', json={'model':'deepseek-flash','api_key':'secret'})
        root = self.client.post('/api/conversations').json()['id']
        def tool_event(index, done=False):
            action = SimpleNamespace(type='search', sources=[{}, {}, {}])
            item = SimpleNamespace(type='web_search_call', status='completed' if done else 'in_progress', action=action)
            return SimpleNamespace(type='response.output_item.done' if done else 'response.output_item.added', output_index=index, item=item)
        events = [DeepSeekReasoningEvent(), tool_event(0), tool_event(0,True), Event(), tool_event(1), tool_event(1,True)]
        class SearchStream(Stream):
            def __iter__(self): return iter(events)
        fake = SimpleNamespace(responses=SimpleNamespace(create=lambda **kwargs: SearchStream()))
        with patch.object(main, 'client', return_value=fake):
            response = self.client.post(f'/api/conversations/{root}/messages', json={'content':'搜索','search':True,'reasoning':True})
        self.assertNotIn('search_status', response.text)
        message = self.client.get(f'/api/conversations/{root}').json()['messages'][-1]
        activities = json.loads(message['tool_events'])
        self.assertEqual([event['area'] for event in activities], ['reasoning','body'])
        self.assertEqual([event['count'] for event in activities], [3,3])

    def test_sdk_sends_deepseek_tool_types(self):
        # Exercise the real OpenAI SDK's serialization without a network call.
        import openai._base_client as base_client
        httpx = getattr(base_client, 'httpx2', None) or getattr(base_client, 'httpx')
        from openai import OpenAI
        captured = []
        def handle(request):
            captured.append(json.loads(request.content))
            return httpx.Response(200, headers={'content-type':'text/event-stream'}, content=b'data: [DONE]\n\n')
        transport = httpx.MockTransport(handle)
        with httpx.Client(transport=transport) as http:
            sdk = OpenAI(api_key='test', base_url='https://example.test', http_client=http)
            with sdk.responses.create(model='deepseek-flash', input='hello', stream=True,
                                      tools=[{'type':'deepseek_web_search'}, {'type':'deepseek_read_url'}]) as stream:
                list(stream)
        self.assertEqual(captured[0]['tools'], [{'type':'deepseek_web_search'}, {'type':'deepseek_read_url'}])

    def test_title_generation_and_manual_rename(self):
        self.client.put('/api/settings', json={'model':'deepseek-flash','api_key':'secret'})
        root = self.client.post('/api/conversations').json()['id']
        with patch.object(main, 'client', return_value=FakeClient()):
            self.client.post(f'/api/conversations/{root}/messages', json={'content':'如何理解注意力机制？'})
            self.client.post(f'/api/conversations/{root}/messages', json={'content':'继续'})
        self.title_mock.assert_called_once()
        self.assertEqual(self.client.get(f'/api/conversations/{root}').json()['title_status'], 'pending')
        title_calls = []
        def create(**kwargs):
            title_calls.append(kwargs)
            return SimpleNamespace(output_text='“注意力机制解析”')
        sdk = SimpleNamespace(responses=SimpleNamespace(create=create))
        main.generate_title(sdk,'deepseek-flash',root,'如何理解注意力机制？')
        result = self.client.get(f'/api/conversations/{root}').json()
        self.assertEqual(result['title'], '注意力机制解析')
        self.assertEqual(result['title_status'], 'ready')
        self.assertIn('如何理解注意力机制？', title_calls[0]['input'])
        self.assertEqual(title_calls[0]['reasoning'], {'effort':'none'})
        with main.db() as c: c.execute("UPDATE conversations SET title_status='pending' WHERE id=?", (root,))
        self.assertEqual(self.client.patch(f'/api/conversations/{root}', json={'title':'自定义标题'}).status_code, 200)
        main.generate_title(sdk,'deepseek-flash',root,'问题')
        self.assertEqual(self.client.get(f'/api/conversations/{root}').json()['title'], '自定义标题')
        self.assertEqual(self.client.patch(f'/api/conversations/{root}', json={'title':'   '}).status_code, 400)
        with main.db() as c: c.execute("UPDATE conversations SET title_status='pending' WHERE id=?", (root,))
        def fail(**kwargs): raise RuntimeError('title service unavailable')
        main.generate_title(SimpleNamespace(responses=SimpleNamespace(create=fail)),'deepseek-flash',root,'问题')
        fallback = self.client.get(f'/api/conversations/{root}').json()
        self.assertEqual(fallback['title'], '自定义标题')
        self.assertEqual(fallback['title_status'], 'ready')

    def test_new_conversation_is_atomic_and_accepts_staged_pdf(self):
        before = len(self.client.get('/api/conversations').json())
        missing_key = self.client.post('/api/conversations/start', data={'content':'hello'})
        self.assertEqual(missing_key.status_code, 400)
        self.assertEqual(len(self.client.get('/api/conversations').json()), before)
        self.client.put('/api/settings', json={'model':'fake','api_key':'secret'})
        invalid = self.client.post('/api/conversations/start', data={'content':'hello'}, files={'files':('bad.pdf', b'not a pdf', 'application/pdf')})
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(len(self.client.get('/api/conversations').json()), before)
        pdf = fitz.open(); page = pdf.new_page(); page.insert_text((72,72), 'Document for the first question')
        content = pdf.tobytes(); pdf.close()
        with patch.object(main, 'client', return_value=FakeClient()):
            response = self.client.post('/api/conversations/start', data={'content':'请解释这份 PDF', 'reasoning':'false'}, files={'files':('paper.pdf', io.BytesIO(content), 'application/pdf')})
        self.assertEqual(response.status_code, 200, response.text)
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
        root = next(event['conversation_id'] for event in events if event['type']=='start')
        item = self.client.get(f'/api/conversations/{root}').json()
        self.assertEqual(len(item['messages']), 2)
        self.assertEqual(item['messages'][0]['content'], '请解释这份 PDF')
        self.assertEqual(item['documents'][0]['filename'], 'paper.pdf')
        with main.db() as c:
            context = main.document_context(c,root,'阅读 PDF')
        self.assertIn('Document for the first question', context)

    def test_deepseek_image_input_history_and_branch(self):
        self.client.put('/api/settings', json={'model':'deepseek-flash','api_key':'secret'})
        pixmap=fitz.Pixmap(fitz.csRGB,fitz.IRect(0,0,2,2),0);pixmap.clear_with(200);png=pixmap.tobytes('png')
        calls=[]
        fake=SimpleNamespace(responses=SimpleNamespace(create=lambda **kwargs:(calls.append(kwargs) or Stream())))
        with patch.object(main,'client',return_value=fake):
            response=self.client.post('/api/conversations/start',data={'content':''},files={'images':('test.png',io.BytesIO(png),'image/png')})
            self.assertEqual(response.status_code,200,response.text)
            events=[json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
            root=next(event['conversation_id'] for event in events if event['type']=='start')
            inputs=calls[-1]['input']; user=next(m for m in inputs if m['role']=='user')
            self.assertEqual(user['content'][0]['type'],'input_text')
            self.assertTrue(user['content'][1]['image_url'].startswith('data:image/png;base64,'))
            stored=self.client.get(f'/api/conversations/{root}').json()['messages']
            self.assertEqual(stored[0]['images'][0]['filename'],'test.png')
            image_id=stored[0]['images'][0]['id']
            image=self.client.get(f'/api/messages/{stored[0]["id"]}/images/{image_id}')
            self.assertEqual(image.content,png)
            self.assertEqual(image.headers['content-type'],'image/png')
            self.assertEqual(self.client.get(f'/api/conversations/{root}/navigation').json()[0]['content'],'[图片]')
            self.client.post(f'/api/conversations/{root}/messages',json={'content':'图片中的内容是什么？'})
            self.assertTrue(any(isinstance(m['content'],list) for m in calls[-1]['input']))
            answer=stored[1]
            branch=self.client.post(f'/api/conversations/{root}/branches',json={'source_message_id':answer['id'],'start_offset':0,'end_offset':2,'quote':'示例'}).json()['id']
            self.client.post(f'/api/conversations/{branch}/messages',json={'content':'继续解释'})
            self.assertTrue(any(isinstance(m['content'],list) for m in calls[-1]['input']))
            self.client.delete(f'/api/conversations/{root}')
            self.assertEqual(self.client.get(f'/api/messages/{stored[0]["id"]}/images/{image_id}').status_code,404)

    def test_invalid_image_and_unsupported_model_do_not_create_chat(self):
        self.client.put('/api/settings',json={'model':'deepseek-v4-pro','api_key':'secret'})
        before=len(self.client.get('/api/conversations').json())
        pixmap=fitz.Pixmap(fitz.csRGB,fitz.IRect(0,0,2,2),0);png=pixmap.tobytes('png')
        response=self.client.post('/api/conversations/start',data={'content':'解释'},files={'images':('image.png',io.BytesIO(png),'image/png')})
        self.assertEqual(response.status_code,400)
        self.assertIn('视觉输入', response.json()['detail'])
        invalid=self.client.post('/api/conversations/start',data={'content':'解释'},files={'images':('bad.png',b'not an image','image/png')})
        self.assertEqual(invalid.status_code,400)
        self.assertEqual(len(self.client.get('/api/conversations').json()),before)

    def test_supported_image_formats(self):
        self.client.put('/api/settings',json={'model':'deepseek-flash','api_key':'secret'})
        pixmap=fitz.Pixmap(fitz.csRGB,fitz.IRect(0,0,2,2),0)
        gif=base64.b64decode('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==')
        webp=base64.b64decode('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEALmk0mk0iIiIiIgBoSygABc6zbAAA')
        files=[('images',('a.png',pixmap.tobytes('png'),'image/png')),
               ('images',('b.jpg',pixmap.tobytes('jpeg'),'image/jpeg')),
               ('images',('c.gif',gif,'image/gif')),
               ('images',('d.webp',webp,'image/webp'))]
        captured=[]
        fake=SimpleNamespace(responses=SimpleNamespace(create=lambda **kwargs:(captured.append(kwargs) or Stream())))
        with patch.object(main,'client',return_value=fake):
            response=self.client.post('/api/conversations/start',data={'content':'图片'},files=files)
        self.assertEqual(response.status_code,200,response.text)
        parts=next(item['content'] for item in captured[0]['input'] if item['role']=='user')
        self.assertEqual([p['image_url'].split(';')[0] for p in parts[1:]],['data:image/png','data:image/jpeg','data:image/gif','data:image/webp'])


if __name__ == '__main__': unittest.main()
