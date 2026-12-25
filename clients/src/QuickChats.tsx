import { LocalCacheLink } from './LocalPreviews.tsx';
import { providerName } from './api.ts';
import { tr } from './locale.ts';
import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Eye,
  EyeOff,
  History,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import { operationId, type Member } from './api.ts';
import { useAction, useUI } from './context.ts';
import { assistant, byRecent, changeQuick, hasDraft, type QuickAction } from './quick.ts';
import { Empty, Field, Footer, Icon, Row, Time } from './shared.tsx';

function archiveLabel(m: Member) {
  return m.archived ? tr('恢复对话') : m.archivePending ? tr('取消归档') : tr('归档');
}

export function useQuickActions() {
  const { api, client, open, say, online } = useUI();
  const { run, busy } = useAction();
  function update(kind: QuickAction, items: Member[], done?: () => void) {
    if (!online || busy || !items.length) return;
    const submit = async () => {
      if (kind === 'delete' && items.some((m) => hasDraft(client.snapshot(), m.sessionId)))
        throw Error('quick_busy');
      await changeQuick(api, kind, items);
      if (kind === 'archive') client.offerArchiveUndo(items.map((m) => m.sessionId));
      await client.refresh();
      done?.();
    };
    if (kind === 'delete') {
      if (
        items.some(
          (m) => m.busy || m.draftBlocked || m.needsHuman || hasDraft(client.snapshot(), m.sessionId),
        )
      ) {
        say(tr('请先处理运行中的任务、待办和各设备的未发内容'));
        return;
      }
      open({
        kind: 'confirm',
        title: tr('删除独立对话？'),
        action: tr('确认删除'),
        danger: true,
        description:
          (items.length === 1 ? tr('「{0}」',items[0].name) : items.length + tr(' 条独立对话')) +
          tr('将从所有设备的历史和检索中移除，无法恢复。已交接的摘要和项目文件保留，附件缓存单独管理。'),
        onConfirm: submit,
      });
      return;
    }
    void run(
      submit,
      kind === 'archive' ? undefined : kind === 'restore' ? tr('已恢复，可在历史中查看') : tr('已更新独立对话'),
    );
  }
  return { busy: busy || !online, update };
}

export function ArchiveUndo() {
  const { client, data, home } = useUI();
  const { update, busy } = useQuickActions();
  const offer = data.undoArchive;
  useEffect(() => {
    if (!offer) return;
    const timer = setTimeout(() => client.offerArchiveUndo([]), Math.max(0, offer.until - Date.now()));
    return () => clearTimeout(timer);
  }, [client, offer]);
  if (!offer) return null;
  const affected = home.members.filter(
    (m) => m.quick && offer.ids.includes(m.sessionId) && (m.archived || m.archivePending),
  );
  if (!affected.length) return null;
  return (
    <div className="row quick-undo">
      <small role="status" className="fill">
        {affected.some((m) => m.archivePending) ? tr('待工作结束后归档') : tr('已归档')} · {affected.length}
      </small>
      <button
        className="link"
        disabled={busy}
        onClick={() => update('restore', affected, () => client.offerArchiveUndo([]))}
      >
        {tr("撤销归档")}
      </button>
    </div>
  );
}

export function MarkUnread({ member: m, done }: { member: Member; done?: () => void }) {
  const { client } = useUI();
  if (!assistant(m) || m.departure) return null;
  return <Row icon={Mail} titleText={tr('标记为未读')} tail={null} onClick={() => {
    client.markUnread(m);
    done?.();
  }} />;
}

export function ContactMenu({ member: m }: { member: Member }) {
  const { api, back, online, home } = useUI();
  const nested = m.scope.kind === 'project' &&
    home.projects.some(p => p.id === m.scope.id && p.coordinatorId !== m.id);
  const { busy, run } = useAction();
  return (
    <section className="form">
      <h3 className="clip">{m.name}</h3>
      <LocalCacheLink sid={m.sessionId} />
      <MarkUnread member={m} done={back} />
      {home.conversationPins && <Row
        icon={m.pinned ? PinOff : Pin}
        titleText={nested ? (m.pinned ? tr('取消项目内置顶') : tr('在项目内置顶'))
          : (m.pinned ? tr('取消置顶') : tr('置顶'))}
        disabled={!online || busy}
        tail={null}
        onClick={() => void run(async () => {
          await api.post('work', { kind: 'pinConversation', sessionId: m.sessionId, pinned: !m.pinned });
          back();
        })}
      />}
    </section>
  );
}

export function QuickMenu({ member: m }: { member: Member }) {
  const { open, back } = useUI();
  const { busy, update } = useQuickActions();
  const sessionId = m.sessionId;
  const run = (kind: QuickAction) => update(kind, [m], kind === 'delete' ? undefined : back);
  return (
    <div className="form">
      <section>
        <h3 className="clip">{m.name}</h3>
        <small>
          {m.model || providerName(m.provider)} · <Time at={m.recent?.at} />
          {m.archived && tr(' · 已归档')}
          {m.hidden && tr(' · 已隐藏')}
        </small>
      </section>
      <section>
        <Row
          icon={Send}
          titleText={tr("交给 Bot 跟进")}
          disabled={busy || !m.recent}
          onClick={() => open({ kind: 'handoff', sessionId })}
        />
        <LocalCacheLink sid={sessionId} />
        <Row icon={Pencil} titleText={tr("重命名")} onClick={() => open({ kind: 'quickRename', sessionId })} />
        {!m.archived && (
          <Row
            icon={m.pinned ? PinOff : Pin}
            titleText={m.pinned ? tr('取消置顶') : tr('置顶')}
            tail={null}
            disabled={busy}
            onClick={() => run(m.pinned ? 'unpin' : 'pin')}
          />
        )}
        <Row
          icon={m.hidden ? Eye : EyeOff}
          titleText={m.hidden ? tr('取消隐藏') : tr('从最近列表隐藏')}
          tail={null}
          disabled={busy}
          onClick={() => run(m.hidden ? 'show' : 'hide')}
        />
        <Row
          icon={m.archived || m.archivePending ? ArchiveRestore : Archive}
          titleText={archiveLabel(m)}
          tail={null}
          disabled={busy}
          onClick={() => run(m.archived || m.archivePending ? 'restore' : 'archive')}
        />
        <Row icon={History} titleText={tr("独立对话与归档")} onClick={() => open({ kind: 'history' })} />
      </section>
      <Row
        icon={Trash2}
        titleText={tr("删除独立对话")}
        className="danger"
        tail={null}
        disabled={busy}
        onClick={() => run('delete')}
      />
    </div>
  );
}

export function RenameQuick({ member }: { member: Member }) {
  const { api, back } = useUI();
  const { busy, run } = useAction();
  const [original] = useState(member);
  const [name, edit] = useState(original.name);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await changeQuick(api, 'rename', [original], name.trim());
          back();
        }, tr('名称已保存'));
      }}
    >
      <Field label={tr("话题名称")}>
        <input required maxLength={120} value={name} onChange={(e) => edit(e.target.value)} />
      </Field>
      <Footer busy={busy} disabled={!name.trim() || name.trim() === original.name} />
    </form>
  );
}

export function Handoff({ member }: { member: Member }) {
  const { members, home, api, jump, open } = useUI();
  const { busy, run } = useAction();
  const [source] = useState(member);
  const [botId, choose] = useState('');
  const [goal, setGoal] = useState(tr('继续跟进「{0}」',source.name));
  const [summary, edit] = useState(source.recent?.text ?? '');
  const bots = members.filter(assistant);
  const changed = source.quickVersion !== member.quickVersion;
  // A timeout can mean that the Server already delivered the handoff.
  const previous = useRef<{ key: string; commandId: string }>(undefined);
  const target = bots.find((b) => b.id === botId);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!target || changed) return;
        const key = JSON.stringify([botId, goal.trim(), summary.trim()]);
        if (previous.current?.key !== key) previous.current = { key, commandId: operationId() };
        const commandId = previous.current.commandId;
        void run(async () => {
          const receipt = await api.call('handoff', {
            commandId,
            botId,
            sessionId: source.sessionId,
            version: source.quickVersion,
            goal: goal.trim(),
            summary: summary.trim(),
          });
          jump(receipt.sessionId, receipt.messageId);
        }, tr('已转交给 ') + target.name);
      }}
    >
      <Field label={tr("接手 Bot")}>
        <select required value={target?.id ?? ''} onChange={(e) => choose(e.target.value)}>
          <option value="">{tr("请选择接手方")}</option>
          {bots.map((b) => {
            const project =
              b.scope.kind === 'project' ? home.projects.find((p) => p.id === b.scope.id)?.name : tr('全局助手');
            const same = bots.some((x) => x.id !== b.id && x.name === b.name);
            return (
              <option key={b.id} value={b.id}>
                {b.name} · {project}
                {b.title && ' · ' + b.title}
                {same && ' · ' + b.id.slice(-6)}
              </option>
            );
          })}
        </select>
      </Field>
      {!bots.length && (
        <button type="button" className="secondary" onClick={() => open({ kind: 'newBot' })}>
          {tr("新建全局助手")}
        </button>
      )}
      <Field label={tr("跟进目标")}>
        <input required maxLength={600} value={goal} onChange={(e) => setGoal(e.target.value)} />
      </Field>
      <Field
        label={tr("交接摘要")}
        hint={tr("已预填最近消息片段。请核对要分享的内容，接手方仅收到目标、摘要和来源引用。")}
      >
        <textarea required rows={5} maxLength={2400} value={summary} onChange={(e) => edit(e.target.value)} />
      </Field>
      {changed && <small className="caution">{tr("原对话已更新，请重新打开交接并核对内容。")}</small>}
      <Footer
        label={tr("转交并打开对话")}
        busy={busy}
        disabled={!target || !goal.trim() || !summary.trim() || changed}
      />
    </form>
  );
}

export function HistoryList() {
  const { home, go, open, data } = useUI();
  const { busy, update } = useQuickActions();
  const [selection, select] = useState<Map<string, Member>>();
  const all = home.members.filter((m) => m.quick && (m.recent || hasDraft(data, m.sessionId))).sort(byRecent);
  const selected = all.flatMap((m) => selection?.get(m.sessionId) ?? []);
  const done = () => select(undefined);
  const group = (title: string, list: Member[]) =>
    list.length > 0 && (
      <section>
        <h3>
          {title} <small>{list.length}</small>
        </h3>
        {list.map((m) => {
          const sid = m.sessionId;
          const info = (
            <>
              {m.pinned && tr('置顶 · ')}
              {m.archivePending && tr('等待归档 · ')}
              {m.hidden && tr('已隐藏 · ')}
              {hasDraft(data, sid) && tr('草稿 · ')}
              {m.model || providerName(m.provider)} <Time at={m.recent?.at} />
            </>
          );
          return (
            <div className="row quick-record" key={sid}>
              {selection ? (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={selection.has(sid)}
                    disabled={!selection.has(sid) && selection.size >= 100}
                    onChange={(e) => {
                      const next = new Map(selection);
                      if (e.target.checked) next.set(sid, m);
                      else next.delete(sid);
                      select(next);
                    }}
                  />
                  <span className="item-copy">
                    <span>{m.name}</span>
                    <small>{info}</small>
                  </span>
                </label>
              ) : (
                <>
                  <Row
                    icon={MessageSquare}
                    titleText={m.name}
                    detail={info}
                    tail={null}
                    onClick={() => go(sid)}
                  />
                  <Icon
                    label={archiveLabel(m)}
                    icon={m.archived || m.archivePending ? ArchiveRestore : Archive}
                    disabled={busy}
                    onClick={() => update(m.archived || m.archivePending ? 'restore' : 'archive', [m])}
                  />
                  <Icon
                    label={m.name + tr(' · 管理独立对话')}
                    icon={MoreHorizontal}
                    onClick={() => open({ kind: 'quick', sessionId: sid })}
                  />
                </>
              )}
            </div>
          );
        })}
      </section>
    );
  return (
    <div className="form">
      <div className="row">
        <button className="link" onClick={() => open({ kind: 'search' })}>
          <Search size={14} />
          {tr("搜索")}
        </button>
        <span className="fill" />
        <button
          className="link"
          disabled={!all.length && !selection}
          onClick={() => select(selection ? undefined : new Map())}
        >
          {selection ? tr('完成') : tr('多选')}
        </button>
      </div>
      <ArchiveUndo />
      {selection && (
        <div className="wrap quick-batch">
          <small>{tr("已选")} {selected.length}</small>
          {selected.some((m) => !m.archived && !m.archivePending) && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                update(
                  'archive',
                  selected.filter((m) => !m.archived && !m.archivePending),
                  done,
                )
              }
            >
              {tr("归档")}
            </button>
          )}
          {selected.some((m) => m.archived || m.archivePending) && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                update(
                  'restore',
                  selected.filter((m) => m.archived || m.archivePending),
                  done,
                )
              }
            >
              {tr("恢复")}
            </button>
          )}
          <button
            className="secondary danger"
            disabled={!selected.length || busy}
            onClick={() => update('delete', selected, done)}
          >
            {tr("删除")}
          </button>
        </div>
      )}
      {!all.length && <Empty>{tr("发送第一条消息后，可以在这里找回独立对话。")}</Empty>}
      {group(
        tr('最近'),
        all.filter((m) => !m.archived && !m.hidden),
      )}
      {group(
        tr('已隐藏'),
        all.filter((m) => !m.archived && m.hidden),
      )}
      {group(
        tr('已归档'),
        all.filter((m) => m.archived),
      )}
      <small>
        {home.quickArchiveDays
          ? tr('闲置 ') + home.quickArchiveDays + tr(' 天后自动归档，置顶和未完成的对话除外。')
          : tr('自动归档已关闭。')}
        {tr("归档后仍可搜索和阅读。")}
      </small>
    </div>
  );
}
