import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';

const dom=new JSDOM('<!doctype html><div id="root"></div>',{url:'http://localhost'});
globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.navigator=dom.window.navigator;
globalThis.FormData=dom.window.FormData;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
URL.createObjectURL=()=>`blob:preview-${Math.random()}`;URL.revokeObjectURL=()=>{};
const {act}=await import('react-dom/test-utils');
let created=false;const calls=[];
const imageMessage={id:'u',conversation_id:'new-id',role:'user',content:'',status:'complete',images:[{id:'img1',filename:'photo.png',media_type:'image/png'}]};
globalThis.fetch=async(url,options={})=>{
  calls.push([url,options.method||'GET']);const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
  if(url==='/api/settings')return json({model:'deepseek-flash',base_url:'',search:false,has_api_key:true,api_key_length:6});
  if(url==='/api/conversations')return json(created?[{id:'new-id',title:'图片内容解析',title_status:'ready',parent_id:null}]:[]);
  if(url==='/api/conversations/start'){
    assert.equal(options.body.get('content'),'');assert.equal(options.body.get('images').name,'photo.png');created=true;
    return new Response('data: '+JSON.stringify({type:'start',conversation_id:'new-id',user_id:'u',assistant_id:'a'})+'\n\n'+
      'data: '+JSON.stringify({type:'delta',text:'图片内容'})+'\n\n');
  }
  if(url==='/api/conversations/new-id')return json({id:'new-id',title:'图片内容解析',title_status:'ready',parent_id:null,messages:[imageMessage],branches:[],documents:[]});
  if(url==='/api/conversations/new-id/navigation')return json([]);
  throw Error('Unexpected request '+url);
};
const server=await createServer({server:{middlewareMode:true},appType:'custom'});
try{
  await act(async()=>{await server.ssrLoadModule('/src/main.tsx');});
  await act(async()=>document.querySelector('.new-chat').click());
  const input=document.querySelector('input[accept^="image/"]');
  const file=new dom.window.File(['image'],'photo.png',{type:'image/png'});
  Object.defineProperty(input,'files',{configurable:true,value:[file]});
  await act(async()=>input.dispatchEvent(new dom.window.Event('change',{bubbles:true})));
  assert.equal(document.querySelector('.image-preview img').alt,'photo.png');
  assert.equal(document.querySelector('.send').disabled,false);
  await act(async()=>document.querySelector('.image-preview button').click());
  assert.equal(document.querySelector('.send').disabled,true);
  await act(async()=>input.dispatchEvent(new dom.window.Event('change',{bubbles:true})));
  await act(async()=>document.querySelector('.send').click());
  assert.ok(calls.some(([url])=>url==='/api/conversations/start'));
  assert.equal(document.querySelector('.message-images img').getAttribute('src'),'/api/messages/u/images/img1');
  console.log('Image selection, removal, image-only send and history passed');
} finally {await server.close();dom.window.close();}
