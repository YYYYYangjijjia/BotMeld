import { useEffect, useRef, useState } from 'react';
import { Maximize, Minimize, RefreshCw } from 'lucide-react';
import { useUI } from './context.ts';
import type { RangeReader } from './media-stream.ts';
import { sizeLabel } from './files.ts';
import { explain } from './errors.ts';
import { tr } from './locale.ts';
import { publicAsset, reportAsset, reportReader, type ReportSource } from './report-assets.ts';

type Asset = {bytes:Uint8Array<ArrayBuffer>;type:string};
type Permission = {url:URL; decide:(allow:boolean)=>void};

function external(url:URL,signal:AbortSignal):Promise<Asset> {
  return new Promise((resolve,reject)=>{
    const frame=document.createElement('iframe');
    const channel=new MessageChannel();
    const finish=(asset?:Asset)=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      channel.port1.close();
      frame.remove();
      if (asset) resolve(asset);
      else reject(Error('external_asset'));
    };
    const abort=()=>finish();
    const timer=setTimeout(abort,20000);
    signal.addEventListener('abort',abort,{once:true});
    channel.port1.onmessage=e=>finish(e.data);
    frame.hidden=true;
    frame.sandbox.add('allow-scripts');
    frame.onload=()=>frame.contentWindow?.postMessage(url.href,'*',[channel.port2]);
    frame.src='./report-network.html';
    document.body.append(frame);
  });
}

export function HtmlReport({text,source}:{text:string;source?:ReportSource}) {
  const {client,api,data}=useUI();
  const host=useRef<HTMLDivElement>(null);
  const [wide,setWide]=useState(false);
  const [reload,retry]=useState(0);
  const [failed,fail]=useState(false);
  const [missing,setMissing]=useState('');
  const [transfer,setTransfer]=useState('');
  const [pending,ask]=useState<Permission[]>([]);
  const scope=JSON.stringify(source && [source.location,source.path]);
  const {account,directoryRevision,scopeVersion}=data;
  useEffect(()=>{
    const body=host.current!;
    const controller=new AbortController();
    const {signal}=controller;
    const valid=()=>!signal.aborted && client.snapshot().account===account &&
      client.snapshot().directoryRevision===directoryRevision && client.snapshot().scopeVersion===scopeVersion;
    const loading=new Map<string,string>();
    setTransfer('');
    const read=reportReader(api,source,valid,(url,received,total,name)=>{
      if (!total) loading.delete(url);
      else {
        loading.set(url,tr('正在读取 {0} · {1} / {2}',name,sizeLabel(received),sizeLabel(total)));
      }
      setTransfer(loading.values().next().value ?? '');
    });
    const frame=document.createElement('iframe');
    frame.title=tr('交互式报告');
    frame.sandbox.add('allow-scripts');
    frame.referrerPolicy='no-referrer';
    frame.allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'";
    const channel=new MessageChannel();
    let count=0, remote=0;
    fail(false);
    const issues=new Map<string,string>();
    const showIssue=()=>setMissing(issues.values().next().value ?? '');
    showIssue();
    ask([]);
    const streams=new Map<string,RangeReader>();
    const load=async(url:string,stream:boolean)=>{
      const target=publicAsset(url);
      if (!target) return read(url,stream?streams:undefined);
      if (++remote>8) throw Error('external_limit');
      const ok=await new Promise<boolean>(decide=>{
        ask(list=>[...list,{url:target,decide}]);
        signal.addEventListener('abort',()=>decide(false),{once:true});
      });
      if (!ok || !valid()) throw Error('external_denied');
      return external(target,signal);
    };
    const timeout=setTimeout(()=>fail(true),10000);
    channel.port1.onmessage=async({data:msg})=>{
      if (!valid()) return;
      if (msg==='ready') { clearTimeout(timeout); return; }
      if (msg==='error') { fail(true); return; }
      if (typeof msg?.replaced==='string' && issues.delete(msg.replaced)) { showIssue(); return; }
      if (!Number.isSafeInteger(msg?.id) || typeof msg.url!=='string') return;
      const id=msg.id;
      try {
        if (msg.offset !== undefined) {
          const stream=streams.get(msg.url);
          if (!stream) throw Error('unavailable_resource');
          const bytes=await stream.read(msg.offset);
          if (valid()) channel.port1.postMessage({id,bytes},[bytes]);
          return;
        }
        if (++count>128) throw Error('asset_limit');
        const asset=await load(msg.url,msg.stream===true);
        if (valid()) channel.port1.postMessage({id,...asset});
      } catch (error) {
        if (!valid()) return;
        const asset=source && reportAsset(source.path,msg.url);
        if (asset && error instanceof Error && error.message==='unavailable_resource')
          issues.set(msg.url,tr('找不到或无法读取 {0}',asset.name));
        else if (asset && error instanceof Error && error.message==='project_file_too_large')
          issues.set(msg.url,tr('{0} 超过 32 MiB，无法自动加载',asset.name));
        else if (asset && error instanceof Error && error.message==='asset_limit')
          issues.set(msg.url,tr('报告资源已达加载上限，未读取 {0}',asset.name));
        else if (asset) issues.set(msg.url,asset.name+' · '+explain(error));
        else fail(true);
        showIssue();
        channel.port1.postMessage({id});
      }
    };
    frame.addEventListener('load',()=>frame.contentWindow?.postMessage(text,'*',[channel.port2]),{once:true});
    frame.src='./report.html';
    body.append(frame);
    return ()=>{
      controller.abort();
      clearTimeout(timeout);
      channel.port1.close();
      frame.remove();
    };
  },[client,api,text,scope,account,directoryRevision,scopeVersion,reload]);

  const choice=pending[0];
  const decide=(allow:boolean)=>{
    choice.decide(allow);
    ask(list=>list.slice(1));
  };
  return <dialog className={'html-report'+(wide?' expanded':'')}
    ref={element=>{
      if (!element || element.open===wide) return;
      if (wide) element.showModal();
      else element.close();
    }} onCancel={event=>{event.preventDefault(); setWide(false);}}>
    <div className="wrap">
      <small className="push">{tr('交互式报告')}</small>
      {(failed || missing) && <button type="button" className="link" onClick={()=>retry(n=>n+1)}>
        <RefreshCw size={14}/>{missing ? tr('重试') : tr('部分内容未加载，重试')}</button>}
      <button type="button" className="link" onClick={()=>setWide(!wide)}>
        {wide ? <Minimize size={15}/> : <Maximize size={15}/>}{wide?tr('退出全屏'):tr('全屏预览')}</button>
    </div>
    {transfer && <small className="clip" title={transfer}>{transfer}</small>}
    {missing && <small role="status" style={{overflowWrap:'anywhere'}}>{missing}</small>}
    {choice && <div className="report-permission">
      <span>{tr('仅本次加载此外部资源？外部脚本可读取报告内容。')}</span>
      <code dir="ltr">{choice.url.href}</code>
      <div className="wrap">
        <button type="button" className="link" onClick={()=>decide(false)}>{tr('跳过')}</button>
        <button type="button" className="link" onClick={()=>decide(true)}>{tr('允许一次')}</button>
      </div>
    </div>}
    <div className="report-body" ref={host}/>
  </dialog>;
}
