import { SyntaxCode } from './SyntaxCode.tsx';
import { themeTokens } from './themeTokens.ts';
import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  themeWarnings,
  readableInk,
  VisualIssue,
  validateCatalog,
  type Pack,
  size,
} from '../../server/src/visual-format.ts';
import { petCatalog } from '../../server/src/work/companions.ts';
import { operationId, type VisualCard } from './api.ts';
import { copyText } from './platform.ts';
import { useUI, useAction, useRead } from './context.ts';
import { feelings, imageFor, presetFor, type Mood } from './portraits.ts';
import { onVisualChange, previewVisual, visualSnapshot } from './visualStore.ts';
import { tr } from './locale.ts';
import { knownReason } from './errors.ts';
import { Loading } from './shared.tsx';
import './visual-workshop.css';

// Uninstalled data must pass exactly the renderer's validation before SVG creation.
function verify(pack: unknown) {
  if (!pack || typeof pack !== 'object' || !('id' in pack)) throw Error('invalid_visual_pack');
  const items: unknown[] = [...visualSnapshot().filter((p) => p.id !== pack.id), pack];
  validateCatalog(items, petCatalog.kinds, petCatalog.items);
  return items.at(-1)!;
}
function Preview({ pack, mood }: { pack: Pack; mood: Mood }) {
  if (pack.type === 'theme')
    return (
      <div className="pack-panels">
        {[pack.light, pack.dark].map((t, i) => (
          <div
            key={i}
            style={{
              ...Object.fromEntries(
                Object.entries(themeTokens(t)).map(([key, color]) => ['--bm-' + key, color ?? 'initial']),
              ),
              background: t.paper,
              color: t.accent,
            }}
          >
            <strong>{i ? tr('夜间') : tr('日间')}</strong>
            <span style={{ background: t.user, color: t.userText ?? t.text ?? readableInk(t.user) }}>
              {tr('消息')}
            </span>
            <code
              style={{
                color: t.syntax?.foreground ?? t.code ?? t.text ?? readableInk(t.soft),
                background: t.syntax?.background ?? t.soft,
              }}
            >
              <SyntaxCode source={'const n = "Hi"'} language="js" />
            </code>
          </div>
        ))}
      </div>
    );
  const kind = pack.type === 'shape' ? pack.id : pack.type === 'motion' ? pack.target : 'bear';
  return previewVisual(pack, () => {
    const pet = { ...presetFor(kind), ...(pack.type === 'item' && { item: pack.id }) };
    return (
      <div className="pack-panels">
        {['#fcf9f5', '#23232a'].map((bg) => (
          <div key={bg} style={{ background: bg }}>
            {[76, 28].map((sz) => (
              <div className="pack-pair" key={sz}>
                <img alt="Bot" src={imageFor(pet, sz, mood)} width={sz} height={sz} />
                <img alt="Worker" src={imageFor(pet, sz, mood, 'none')} width={sz} height={sz} />
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  });
}
function Draft({
  item,
  mood,
  choose,
}: {
  item: VisualCard;
  mood: Mood;
  choose: (p: Pack, session?: string) => void;
}) {
  const { api, home } = useUI();
  const { value, error, retry } = useRead(
    'draft:' + item.sessionId + ':' + item.id + home.visuals?.workshop?.preview?.key,
    async () =>
      verify(
        (await api.call('visualEdit', { action: 'read', id: item.id, draftSession: item.sessionId })).pack,
      ),
  );
  if (!value) return <Loading error={error} retry={retry} />;
  return (
    <button type="button" className="pack-draft" onClick={() => choose(value, item.sessionId)}>
      <span>{value.label}</span>
      <Preview pack={value} mood={mood} />
    </button>
  );
}

export function VisualWorkshop({ sessionId }: { sessionId?: string }) {
  const { palette, members, current, home, api, online, notifyError, say } = useUI();
  const [draft, show] = useState<Pack>();
  const [draftSession, fromSession] = useState<string>();
  const [mood, pose] = useState<Mood>('idle');
  const [text, edit] = useState('');
  const [message, note] = useState('');
  const choices = members.filter((m) => m.role === 'bot' && !m.quick && !m.departure && !m.archived);
  const [target, pick] = useState(
    choices.find((m) => m.sessionId === (sessionId ?? current?.sessionId))?.id ?? '',
  );
  const member = choices.find((m) => m.id === target);
  const { run, busy } = useAction();
  const packs = useSyncExternalStore(onVisualChange, visualSnapshot);
  const stamp = home.visuals?.workshop;
  const { value, error, retry } = useRead(
    'packs:' + stamp?.preview?.key + ':' + (stamp?.extended ?? stamp?.catalog ?? home.visuals)?.revision,
    () => api.call('visualEdit', { action: 'list' }),
  );
  const staged = value?.drafts.filter((p) => !sessionId || p.sessionId === sessionId);
  const installed = value?.installed.find((p) => p.id === draft?.id);
  const ready = useMemo(() => {
    if (!draft) return;
    try {
      return verify(draft);
    } catch {
      return;
    }
  }, [draft, packs]);
  function choose(pack: Pack, session?: string) {
    fromSession(session);
    show(pack);
    note('');
  }
  function parse(s: string) {
    try {
      if (size(s) > 65536) throw Error('invalid_visual_pack');
      choose(verify(JSON.parse(s)));
    } catch (e) {
      show(undefined);
      note(
        (e instanceof VisualIssue && knownReason(e.code)) ||
          tr('无法预览。请检查格式、颜色对比度和配饰引用。'),
      );
    }
  }
  function act(action: string, p?: VisualCard) {
    void run(async () => {
      if (p && action === 'read') {
        const res = await api.call('visualEdit', { action, id: p.id, draft: false });
        choose(res.pack);
        return;
      }
      const args = p
        ? { id: p.id, version: p.version, draft: false }
        : { pack: ready, shared: true, memberId: member?.id, draft: !!draftSession, draftSession };
      await api.call('visualEdit', { action, key: operationId(), ...args });
      show(undefined);
      edit('');
      note(action === 'apply' ? tr('已提交应用，设备自动同步。') : tr('素材库已更新'));
      retry();
    });
  }
  const enabled = online && !busy;
  return (
    <div className="form visual-workshop">
      {message && <div role="status">{message}</div>}
      <div className="pet-poses" role="group" aria-label={tr('预览状态')}>
        {Object.entries(feelings).map(([k, v]) => (
          <button key={k} type="button" aria-pressed={mood === k} onClick={() => pose(k as Mood)}>
            {v}
          </button>
        ))}
      </div>
      {ready && (
        <section>
          <h3>
            {ready.label} · v{ready.version}
          </h3>
          <Preview pack={ready} mood={mood} />
          {ready.type === 'theme' ? (
            <>
              {!installed && <small>{tr('保存后自动加入共享库')}</small>}
              {themeWarnings(ready).map(({ field, suggestion }, i) => (
                <small key={i}>
                  {field} · {tr('对比度偏低，建议使用')} {suggestion}
                </small>
              ))}
              <small>{tr('主题选择只影响此设备')}</small>
            </>
          ) : (
            ready.type !== 'motion' && (
              <label>
                {tr('应用到')}
                <select value={member?.id ?? ''} onChange={(e) => pick(e.target.value)}>
                  <option value="">{tr('选择成员')}</option>
                  {choices.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} · {home.projects.find((p) => p.id === m.scope.id)?.name ?? tr('独立对话')}
                    </option>
                  ))}
                </select>
              </label>
            )
          )}
          <div className="pack-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => void copyText(JSON.stringify(ready)).then(() => say(tr('已复制')), notifyError)}
            >
              {tr('复制 JSON')}
            </button>
            <button type="button" className="secondary" disabled={!enabled} onClick={() => act('save')}>
              {tr('保存')}
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                !enabled ||
                (!member && ready.type !== 'theme' && ready.type !== 'motion') ||
                installed?.disabled
              }
              onClick={() => act('apply')}
            >
              {tr('应用')}
            </button>
          </div>
        </section>
      )}
      {!!staged?.length && (
        <section>
          <h3>{tr('待选方案')}</h3>
          {staged.map((p) => (
            <Draft key={p.sessionId + ':' + p.id} item={p} mood={mood} choose={choose} />
          ))}
        </section>
      )}
      <section>
        <h3>{tr('导入素材包')}</h3>
        <textarea
          rows={3}
          placeholder={tr('粘贴一个 JSON 素材包')}
          value={text}
          onChange={(e) => edit(e.target.value)}
        />
        <div className="pack-actions">
          <label className="link">
            {tr('选择 JSON 文件')}
            <input
              type="file"
              hidden
              accept=".json,application/json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f && f.size <= 65536) void f.text().then(parse, notifyError);
                else if (f) parse('');
              }}
            />
          </label>
          <button type="button" className="secondary" disabled={!text.trim()} onClick={() => parse(text)}>
            {tr('预览')}
          </button>
        </div>
      </section>
      {!value ? (
        <Loading error={error} retry={retry} />
      ) : (
        !!value.installed.length && (
          <section>
            <h3>{tr('已保存素材')}</h3>
            {value.installed.map((p) => (
              <div key={p.id} className="pack-actions">
                <button type="button" className="link" disabled={!enabled} onClick={() => act('read', p)}>
                  {p.label} · v{p.version}
                </button>
                <small>{p.shared ? tr('共享') : tr('仅此设备')}</small>
                {palette === p.id && <small>{tr('本机已选')}</small>}
                {value.source && !p.shared && p.type === 'theme' && (
                  <button type="button" className="link" disabled={!enabled} onClick={() => act('share', p)}>
                    {tr('将主题加入共享库')}
                  </button>
                )}
                {(p.disabled || p.previous) && (
                  <button
                    type="button"
                    className="link"
                    disabled={!enabled}
                    onClick={() => act('restore', p)}
                  >
                    {p.disabled ? tr('恢复') : tr('还原上一版')}
                  </button>
                )}
                {!p.disabled && (
                  <button
                    type="button"
                    className="link"
                    disabled={!enabled}
                    onClick={() => act('disable', p)}
                  >
                    {tr('停用')}
                  </button>
                )}
              </div>
            ))}
          </section>
        )
      )}
    </div>
  );
}
