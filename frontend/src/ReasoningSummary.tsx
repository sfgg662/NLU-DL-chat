import { useId, useLayoutEffect, useRef, useState } from 'react';
import MarkdownMessage from './MarkdownMessage';
import ToolActivity, {type ToolEvent} from './ToolActivity';

export default function ReasoningSummary({text,kind,events=[]}:{text:string;kind?:'content'|'summary';events?:ToolEvent[]}) {
  const [mode,setMode] = useState<'preview'|'expanded'|'hidden'>('preview');
  const [overflow,setOverflow] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const contentId = useId();
  useLayoutEffect(()=>{
    if(mode!=='preview'||!content.current)return;
    const el=content.current;
    const measure=()=>setOverflow(el.scrollHeight>el.clientHeight+1);
    measure();
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure);
    observer?.observe(el);
    return ()=>observer?.disconnect();
  },[text,events,mode]);
  return <section className="reasoning-box reasoning-panel">
    <div className="reasoning-heading">
      <div className="reasoning-title"><span className="reasoning-icon">✧</span><span>{kind==='content'?'思考过程':'思考摘要'}</span></div>
      <div className="reasoning-actions">
        {mode==='hidden'||(mode==='preview'&&overflow)
          ? <button type="button" aria-expanded="false" aria-controls={contentId} onClick={()=>setMode('expanded')}>展开</button>
          : <button type="button" aria-expanded="true" aria-controls={contentId} onClick={()=>setMode('hidden')}>收起</button>}
      </div>
    </div>
    <div ref={content} id={contentId} hidden={mode==='hidden'} className={'reasoning-content '+(mode==='preview'?'preview':'')}>{mode!=='hidden'&&<><ToolActivity events={events}/>{text&&<MarkdownMessage content={text}/>}</>}</div>
    {mode==='preview'&&overflow&&<div className="reasoning-fade" aria-hidden="true"/>}
  </section>;
}
