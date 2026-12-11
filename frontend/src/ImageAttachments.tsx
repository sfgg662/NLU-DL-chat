import { useEffect, useState } from 'react';
import {CloseIcon} from './Icons';

export default function ImageAttachments({files,remove}:{files:File[];remove:(index:number)=>void}) {
  const [previews,setPreviews]=useState<string[]>([]);
  useEffect(()=>{const urls=files.map(file=>URL.createObjectURL(file));setPreviews(urls);return()=>urls.forEach(url=>URL.revokeObjectURL(url));},[files]);
  if(!files.length)return null;
  return <div className="image-previews">{files.map((file,index)=><div className="image-preview" key={`${file.name}-${file.lastModified}-${index}`}>
    {previews[index]&&<img src={previews[index]} alt={file.name}/>}<button type="button" aria-label={'移除图片 '+file.name} title="移除图片" onClick={()=>remove(index)}><CloseIcon size={13}/></button>
  </div>)}</div>;
}
