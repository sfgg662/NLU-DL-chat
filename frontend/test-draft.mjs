import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';

const dom=new JSDOM('<!doctype html><div id="root"></div>',{url:'http://localhost'});
globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.navigator=dom.window.navigator;
globalThis.FormData=dom.window.FormData;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {act}=await import('react-dom/test-utils');
let fail=true;let created=false;const requests=[];
globalThis.fetch=async (url,options={})=>{
  requests.push([url,options.method||'GET']);
  const answer=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
  if(url==='/api/settings')return answer({model:'deepseek-flash',base_url:'',search:false,has_api_key:true,api_key_length:6});
  if(url==='/api/conversations')return answer(created?[{id:'new-id',title:'标题',title_status:'ready',parent_id:null}]:[]);
  if(url==='/api/conversations/start'){
    assert.equal(options.body.get('content'),'第一条问题');
    assert.equal(options.body.get('files').name,'test.pdf');
    if(fail)return new Response(JSON.stringify({detail:'模拟发送失败'}),{status:400,headers:{'Content-Type':'application/json'}});
    created=true;
    return new Response('data: '+JSON.stringify({type:'start',conversation_id:'new-id',user_id:'u',assistant_id:'a'})+'\n\n'+
      'data: '+JSON.stringify({type:'delta',text:'回答'})+'\n\n');
  }
  if(url==='/api/conversations/new-id')return answer({id:'new-id',title:'标题',title_status:'ready',parent_id:null,messages:[],branches:[],documents:[]});
  if(url==='/api/conversations/new-id/navigation')return answer([]);
  throw Error('Unexpected request '+url);
};
const server=await createServer({server:{middlewareMode:true},appType:'custom'});
try{
  await act(async()=>{await server.ssrLoadModule('/src/main.tsx');});
  for(let i=0;i<3;i++)await act(async()=>document.querySelector('.new-chat').click());
  assert.equal(requests.filter(([url,method])=>url==='/api/conversations'&&method==='POST').length,0);
  assert.equal(document.querySelectorAll('.chat-item').length,0);
  const fileInput=document.querySelector('input[type="file"]');
  Object.defineProperty(fileInput,'files',{configurable:true,value:[new dom.window.File(['example'],'test.pdf',{type:'application/pdf'})]});
  await act(async()=>fileInput.dispatchEvent(new dom.window.Event('change',{bubbles:true})));
  assert.match(document.querySelector('.documents').textContent,/待发送/);
  assert.equal(requests.filter(([url])=>url==='/api/documents').length,0);
  const textarea=document.querySelector('.composer textarea');
  await act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value').set.call(textarea,'第一条问题');textarea.dispatchEvent(new dom.window.Event('input',{bubbles:true}));});
  await act(async()=>document.querySelector('.send').click());
  assert.equal(document.querySelectorAll('.chat-item').length,0);
  assert.equal(document.querySelector('.composer textarea').value,'第一条问题');
  assert.equal(document.querySelectorAll('.message').length,0);
  assert.match(document.querySelector('.documents').textContent,/test.pdf/);
  fail=false;
  await act(async()=>document.querySelector('.send').click());
  assert.equal(requests.filter(([url])=>url==='/api/conversations/start').length,2);
  assert.equal(document.querySelectorAll('.chat-item').length,1);
  assert.match(document.querySelector('.chat-item').textContent,/标题/);
  console.log('New conversation stays a draft until the first accepted message');
} finally {await server.close();dom.window.close();}
