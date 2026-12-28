import { useState } from 'react';
import { FilePlus2, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { useAction, useUI } from './context.ts';
import { Field } from './shared.tsx';
import { tr, translated } from './locale.ts';
import { childPath, filePart, type ProjectEntry } from './files.ts';

const labels = translated({create:'新建文本文件',mkdir:'新建文件夹',rename:'重命名',edit:'编辑文件'});

export function FileManager({path, items, hidden, parent, refresh}: {
  path: string; items: ProjectEntry[]; hidden: boolean; parent?: string; refresh: () => void;
}) {
  const { api, open, online } = useUI();
  const { busy, run } = useAction();
  const [selection, select] = useState<ProjectEntry>();
  const [draft, set] = useState<{action:keyof typeof labels; name:string; text:string}>();
  const disabled = busy || !online;
  const entry = selection && childPath(path,selection.name);
  const host = parent ? {server:'host',parent} : {};
  const clear = () => { set(undefined); select(undefined); };
  const changed = selection && !items.some(item => item.name === selection.name && item.revision === selection.revision);
  const remove = selection?.folder ? tr('删除空文件夹') : tr('删除文件');
  const edit = () => void run(async () => {
    if (!selection || !entry) return;
    const page = await filePart(api,{server:parent?'host':hidden?'hidden':'1'},entry,selection.revision,0);
    if (!('content' in page)) throw Error('preview_unsupported');
    const bytes = Uint8Array.from(atob(page.content),v=>v.charCodeAt(0));
    if (bytes.length !== selection.bytes || bytes.includes(0)) throw Error('preview_unsupported');
    const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    set({action:'edit', name:selection.name, text});
  });
  if (draft) {
    const {action, name, text} = draft;
    const isText = action === 'create' || action === 'edit';
    const tooLarge = isText && new TextEncoder().encode(text).length > 128*1024;
    const invalid = disabled || changed || tooLarge || !name.trim() || name==='.' || name==='..' || name.includes('/') || (!parent && name.includes('\\')) ||
      (!hidden && name.startsWith('.')) || (action === 'rename' && name === selection?.name);
    return <form className="file-options" onSubmit={e => {
      e.preventDefault();
      if (!invalid) void run(async () => {
        await api.call('manageFile',{...host, action, path:entry ?? childPath(path,name), revision:selection?.revision,
          ...(action==='rename' && {name}), ...(isText && {content:text})});
        clear(); refresh();
      },tr('服务器文件已更新'));
    }}>
      <b>{action === 'edit' ? name : labels[action]}</b>
      {action !== 'edit' && <Field label={action==='mkdir' ? tr('文件夹名') : action==='rename' ? tr('新名称') : tr('文件名')}>
        <input required disabled={busy} value={name} maxLength={255} onChange={e=>set({...draft,name:e.target.value})}/>
      </Field>}
      {isText && <Field label={tr('文件内容')}>
        <textarea aria-label={tr('文件内容')} disabled={busy} rows={9} spellCheck={false} value={text} onChange={e=>set({...draft,text:e.target.value})}/>
      </Field>}
      {isText && <small className={tooLarge?'caution':''}>{tr('仅可编辑不超过 128 KiB 的 UTF-8 文本。')}</small>}
      {changed && <small className="caution">{tr('文件在读取期间已变化，请重新打开。')}</small>}
      <div className="wrap"><button type="button" disabled={busy} className="link" onClick={clear}>{tr('取消')}</button>
        <button disabled={invalid} className="primary">{tr('保存')}</button>
      </div>
    </form>;
  }
  return <div className="file-options">
    <div className="wrap">
      <button disabled={disabled} className="link" onClick={()=>{select(undefined);set({action:'create',name:'',text:''});}}>
        <FilePlus2 size={15}/>{labels.create}</button>
      <button disabled={disabled} className="link" onClick={()=>{select(undefined);set({action:'mkdir',name:'',text:''});}}>
        <FolderPlus size={15}/>{labels.mkdir}</button>
    </div>
    {!!items.length && <select aria-label={tr('选择要管理的文件')} value={selection?.name || ''} disabled={disabled}
      onChange={e=>select(items.find(item=>item.name===e.target.value))}>
      <option value="">{tr('选择文件或文件夹')}</option>
      {items.map(item=><option key={item.name} value={item.name}>{item.name}{item.folder && '/'}</option>)}
    </select>}
    {selection && <div className="wrap">
      {!selection.folder && <>
        {selection.bytes<=128*1024 && <button disabled={disabled || changed} className="link" onClick={edit}>
          <Pencil size={14}/>{labels.edit}</button>}
        <button disabled={disabled || changed} className="link" onClick={()=>set({action:'rename',name:selection.name,text:''})}>{labels.rename}</button>
      </>}
      <button className="link danger" disabled={disabled || changed || !selection.revision} onClick={()=>open({
        kind:'confirm',title:tr('确认删除「{0}」？',selection.name),description:entry+' · '+tr('此操作无法撤销。'),
        danger:true,action:remove,onConfirm:async()=>{
          await api.call('manageFile',{...host,action:'remove',path:entry,revision:selection.revision,confirmed:true});
          clear(); refresh();
        },
      })}><Trash2 size={14}/>{remove}</button>
    </div>}
  </div>;
}
