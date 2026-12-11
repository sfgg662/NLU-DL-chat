import {SearchIcon,ReadIcon} from './Icons';

export type ToolEvent = {id:string; area:'reasoning'|'body'; kind:'search'|'read'; status:'running'|'complete'|'failed'|'interrupted'; count?:number};

export default function ToolActivity({events}:{events:ToolEvent[]}) {
  if (!events.length) return null;
  return <div className="tool-activities">{events.map(event=>{
    let label = event.kind==='read' ? '正在读取网页…' : '正在搜索网页…';
    if (event.status==='failed') label = event.kind==='read' ? '网页读取失败' : '网页搜索失败';
    if (event.status==='interrupted') label = event.kind==='read' ? '网页读取已中断' : '网页搜索已中断';
    if (event.status==='complete') label = event.kind==='read' ? '网页读取完成' : event.count===undefined ? '搜索完成' : `找到 ${event.count} 条结果`;
    return <div className="tool-activity" key={event.id}><span className={'tool-activity-icon '+(event.status==='running'?'working':'')} aria-hidden="true">{event.kind==='read'?<ReadIcon size={13}/>:<SearchIcon size={13}/>}</span><span>{label}</span></div>;
  })}</div>;
}
