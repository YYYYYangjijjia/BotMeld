import { mediaReader, streamable } from './media-range.ts';
import type { Api } from './api.ts';
import { mime } from './file-types.ts';
import { maxFile, readProjectFile, type FileLocation } from './files.ts';

export type ReportSource = {location: FileLocation; path: string};
const types: Record<string,string> = {
  css:'text/css', js:'text/javascript', mjs:'text/javascript', json:'application/json',
  csv:'text/csv', tsv:'text/tab-separated-values', svg:'image/svg+xml',
  vtt:'text/vtt',srt:'application/x-subrip',txt:'text/plain',xml:'application/xml',
  md:'text/markdown',geojson:'application/geo+json',jsonl:'application/x-ndjson',
  woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf', otf:'font/otf',
};

export function reportAsset(documentPath:string, reference:string) {
  if (!reference || reference.length>2048 || /[\\:\x00-\x1f]/.test(reference) || reference.startsWith('/'))
    return;
  const path = documentPath.split('/').slice(0,-1);
  const parts = reference.split(/[?#]/,1)[0].split('/');
  for (const part of parts) {
    if (part==='.') continue;
    if (part==='..') {
      if (!path.length) return;
      path.pop();
      continue;
    }
    let name;
    try { name=decodeURIComponent(part); } catch { return; }
    if (!name || name.startsWith('.') || /[\\/%:\x00-\x1f]/.test(name)) return;
    path.push(name);
  }
  if (!path.length || path.some(n=>!n || n.startsWith('.'))) return;
  const name=path.pop()!;
  const ext=name.split('.').at(-1)!.toLowerCase();
  const type=Object.hasOwn(types,ext) ? types[ext] : mime(name);
  if (!type || !Object.hasOwn(types,ext) && !/^(image|audio|video)\//.test(type)) return;
  return {directory:path.join('/'),name,type};
}

export function publicAsset(reference:string) {
  if (!/^https:\/\//i.test(reference) || reference.length>2048) return;
  try {
    const url=new URL(reference);
    if (url.username || url.password || url.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
        /\.(localhost|local|internal|lan|home|arpa)$/.test(url.hostname)) return;
    return url;
  } catch { return; }
}

export function reportReader(api:Api, source:ReportSource|undefined, valid:()=>boolean,
  progress?:(url:string, received:number, total:number, name:string)=>void) {
  let left=64*1024*1024;
  return async (url:string, streams?:Map<string,ReturnType<typeof mediaReader>>) => {
    if (!valid() || !source || 'server' in source.location) throw Error('no_workspace');
    const asset=reportAsset(source.path,url);
    if (!asset) throw Error('invalid_resource');
    const {directory,name,type}=asset;
    const listing=await api.call('projectFiles',{...source.location,path:directory});
    const entry='items' in listing && listing.items.find(item=>item.name===name && !item.folder &&
      !('link' in item && item.link));
    if (!entry || !valid()) throw Error('unavailable_resource');
    const path=directory ? directory+'/'+name : name;
    if (streams && entry.revision && streamable(name,entry.bytes)) {
      streams.set(url, mediaReader(api,{location:source.location,path,item:entry},valid));
      return {bytes:new Uint8Array(0),type,size:entry.bytes};
    }
    if (entry.bytes>maxFile) throw Error('project_file_too_large');
    if (entry.bytes>left) throw Error('asset_limit');
    left-=entry.bytes;
    const show=entry.bytes>=256*1024;
    const update=(n:number)=>{ if (show && valid()) progress?.(url,n,entry.bytes,name); };
    update(0);
    try {
      const bytes=await readProjectFile(api,source.location,path,
        entry,valid,update,{resolvedLink:true});
      return {bytes,type};
    } finally {
      if (show && valid()) progress?.(url,0,0,name);
    }
  };
}
