import { isMobile } from './platform.ts';
import { tr, translated } from './locale.ts';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  AtSign,
  Bell,
  Check,
  Crown,
  CornerUpLeft,
  FileText,
  Pencil,
  Star,
  Tags,
  Undo2,
  Workflow,
  X,
} from 'lucide-react';
import type { Post, Ref } from './api.ts';
import { ShareableText } from './MessageActions.tsx';
import { memberName, postRef, useAction, useUI } from './context.ts';
import { Avatar, Empty, Field, Footer, Icon, Loading, Time } from './shared.tsx';
import { AttributesLine } from './BoardFields.tsx';
import { RulesList } from './BoardRules.tsx';
import { IncidentList, TagList } from './BoardActivity.tsx';
import './board.css';
import { Rich } from './Rich.tsx';
import { useVoice } from './Voice.tsx';
import { loopRail } from './paletteRail.ts';

const states: Record<string, string> = translated({
  pending: '待投递',
  queued: '已排队',
  recorded: '已记录',
  delivered: '已投递',
  applied: '已处理',
  uncertain: '待核对',
  invalid: '已失效',
  expired: '已过期',
  revoked: '访问已撤销',
  cancelled: '已取消',
  suppressed: '已读',
});
const responseLabels = translated({
  pending: '待回应',
  responding: '回应中',
  replied: '已回应',
  incomplete: '未完整回应',
  uncertain: '待核对',
});
function PostReceipts({ post }: { post: Post }) {
  const { home, go } = useUI();
  if (!post.receipts?.length) return null;
  const responses = post.receipts.flatMap(r => r.response ? [{ memberId: r.memberId, ...r.response }] : []);
  const count = responses.filter(r => r.state === 'replied').length;
  return (
    <div className="board-receipts">
      <details className="receipts">
        <summary>{tr('投递详情 ·')} {post.receipts.length}</summary>
        {post.receipts.map(r => (
          <div key={r.memberId}>
            {memberName(home, r.memberId)} · {r.state==='suppressed'&&!r.readAt ? tr('静默') : states[r.state] ?? r.state}
            <Time at={r.at} />
          </div>
        ))}
      </details>
      {responses.length > 0 && (
        <details className="receipts responses">
          <summary>{tr('回执详情')} · {tr('已回应')} {count}/{responses.length}</summary>
          {responses.map(r => {
            const m = home.members.find(m => m.id === r.memberId);
            const name = memberName(home, r.memberId);
            return (
              <div key={r.memberId}>
                <button className="link" disabled={!m} aria-description={tr('打开 ') + name + tr(' 的会话')}
                  onClick={() => m && go(m.sessionId)}>
                  <span className="clip">{name}</span> · {responseLabels[r.state]}
                </button>
                <Time at={r.at} />
              </div>
            );
          })}
        </details>
      )}
    </div>
  );
}
function BoardPost({ post: p, quote }: { post: Post; quote: (r: Ref) => void }) {
  const { home, open, bot, data } = useUI();
  const author = home.members.find((m) => m.id === p.senderId);
  const previous = p.reply?.valid
    ? data.board?.items.find((i) => i.messageId === p.reply?.messageId && !i.withdrawn)
    : undefined;
  const decision = p.kind === 'decision';
  const active = data.board?.activeDecision?.messageId === p.messageId;
  const own = p.senderId === 'user';
  return (
    <article className={'board-post' + (active ? ' decision' : '')}>
      <div className="line-meta">
        {author && <Avatar member={author} size={26} />}
        <strong className="clip">{memberName(home, p.senderId)}</strong>
        {decision && (
          <span className="caution">
            <Star size={12} /> {active ? tr('全队决定') : tr('历史决定')}
          </span>
        )}
        <span className="fill" />
        {p.version > 1 && !p.withdrawn && tr('已编辑')}
        <Time at={p.at} />
      </div>
      {p.withdrawn ? (
        <small>{tr("消息已撤回")}</small>
      ) : (
        <>
          {p.reply && (
            <div className="citation">
              <span>{previous?.text ?? tr('引用的消息已变化')}</span>
            </div>
          )}
          {p.mentions.length > 0 && (
            <small className="accent">{p.mentions.map((m) => '@' + memberName(home, m)).join(' ')}</small>
          )}
          <AttributesLine attributes={p.attributes}/>
          <ShareableText text={p.text}><Rich text={p.text} /></ShareableText>
          {p.report && bot && (
            <button className="chip" onClick={() => open({ kind: 'report', botId: bot.id, ...p.report! })}>
              <FileText size={14} />
              {tr("关联报告 v")}{p.report.version}
            </button>
          )}
          <div className="row board-buttons">
            <button onClick={() => quote(postRef(p))}>
              <CornerUpLeft size={14} />
              {tr("引用")}
            </button>
            {bot && (
              <button onClick={() => open({ kind: 'delegate', bot, board: postRef(p) })}>
                <Workflow size={14} />
                {tr("据此派工")}
              </button>
            )}
            <span className="fill" />
            {own && (!decision || active) && (
              <>
                <Icon
                  size={14}
                  label={tr("修改公告")}
                  icon={Pencil}
                  onClick={() => open({ kind: 'revisePost', post: p })}
                />
                <Icon
                  size={14}
                  label={tr("撤回公告")}
                  icon={Undo2}
                  onClick={() => open({ kind: 'revisePost', post: p, withdraw: true })}
                />
              </>
            )}
          </div>
        </>
      )}
      <PostReceipts key={p.version} post={p} />
    </article>
  );
}

function MentionStrip({ children, loop }: { children: ReactNode; loop: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!loop) return;
    const strip = row.current!;
    const rail = loopRail(strip, strip, width => width < 258 ? 2 : 3);
    return () => rail.destroy();
  }, [loop]);
  return <div className="mention-strip" data-loop={loop || undefined} ref={row}>{children}</div>;
}

export function BoardPanel({ offsets, section, view }: {
  offsets: Map<string, number>;
  section: string;
  view: (section: string) => void;
}) {
  const { project, current, members, home, data, client, api, open, online, panel, phone } = useUI();
  const b = data.board,
    sessionId = current!.sessionId;
  const { busy, run } = useAction();
  const [decision, decide] = useState(false),
    [choose, pick] = useState(false);
  const [mentions, mention] = useState<string[]>([]);
  const key = (decision ? 'decision:' : 'post:') + project!.id;
  const draft = data.drafts[key];
  const attributes = draft?.attributes;
  const text = draft?.text ?? '';
  const reply = draft?.quotes?.[0];
  const quote = (r?: Ref) => client.draft(key, text, r ? [r] : undefined);
  const area = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const voice=useVoice({input:field,draftKey:key,member:current,project,onlyFocused:true,disabled:busy||!b||section!=='posts'||panel!=='board'});
  const position = 'board:' + project!.id;
  const follow = useRef(!offsets.has(position));
  const last = b?.items.at(-1)?.seq;
  useLayoutEffect(() => {
    if (area.current && panel === 'board' && section === 'posts')
      area.current.scrollTop = follow.current ? area.current.scrollHeight : (offsets.get(position) ?? 0);
  }, [panel, last, offsets, position,section]);
  const editing = phone && !!b && panel === 'board' && section === 'posts';
  useLayoutEffect(() => {
    const input = field.current;
    if (!editing || !input) return;
    // A keyboard resize can shorten the textarea after WebKit already
    // scrolled its caret into view. Leave mid-draft selections alone.
    const observer = new ResizeObserver(() => {
      if (document.activeElement === input && input.selectionStart === input.value.length)
        input.scrollTop = input.scrollHeight;
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [editing]);
  if (!b) return <Loading />;
  const supported = !!b.rules;
  const hasAttributes = supported && !!attributes;
  const posts = !supported || section === 'posts';
  const source = b.items.find(
    (i) => i.messageId === reply?.messageId && i.version === reply.version && !i.withdrawn,
  );
  async function send() {
    await api.post('postBoard', {
      kind: decision ? 'decision' : 'post',
      sessionId,
      projectId: project!.id,
      text: text.trim(),
      reply,
      ...(decision ? { confirmed: true, replaces: b?.activeDecision } : { mentions, attributes: hasAttributes ? attributes : undefined }),
    });
    if (client.snapshot().drafts[key] === draft) client.draft(key, '');
    follow.current = true;
    mention([]);
    pick(false);
    decide(false);
  }
  function publish() {
    if (!online || !text.trim() || busy || (reply && !source)) return;
    if (decision)
      open({
        kind: 'confirm',
        title: tr('发布全队决定'),
        description: tr('这条决定会通知相关成员，取代本项目的现行决定。\n\n') + text,
        action: tr('确认发布'),
        onConfirm: send,
      });
    else void run(send, tr('已发布到共享板'));
  }
  const picking = !decision && (choose || mentions.length > 0);
  const people = picking ? members.filter(m => m.scope.kind === 'project' && m.scope.id === project?.id &&
    !m.archived && (choose || mentions.includes(m.id))) : [];
  const lead = project!.coordinatorId;
  if (phone) people.sort((a,b) => Number(b.id === lead) - Number(a.id === lead));
  const choices = people.map(m => (
    <button key={m.id} className="chip" aria-pressed={mentions.includes(m.id)}
      aria-description={phone && m.id === lead ? tr('项目协调者') : undefined}
      onClick={() => mention(v => v.includes(m.id) ? v.filter(id => id !== m.id) : [...v,m.id])}>
      <Avatar member={m} size={19} />
      {phone && m.id === lead && <Crown size={12} strokeWidth={2.2} aria-hidden />}
      {phone ? <span className="clip">{m.name}</span> : m.name}
    </button>
  ));
  // A tap on @ or a member should preserve the keyboard, caret and selection.
  const retainFocus = phone ? (event: React.MouseEvent) => {
    if (document.activeElement === field.current) event.preventDefault();
  } : undefined;
  return (
    <>
      {supported ? <div className="board-switch" role="group" aria-label={project!.name}>
        {[['posts',tr('消息')],['rules',tr('订阅与职责')],['events',tr('事件处理')],['tags',tr('标签')]].map(([id,label])=>
          <button key={id} aria-pressed={section===id} onClick={()=>view(id)}>{label}</button>)}
      </div> : <div className="board-scope">
        <span className="clip">{project!.name}</span>
        <button disabled={data.projectActivity?.board === b}
          aria-description={tr('管理 ') + current!.name + tr(' 的订阅')} onClick={() => open({ kind: 'subscribe' })}>
          <Bell size={14} />
          {b.subscription && b.subscription.mode !== 'off' ? tr('已订阅') : tr('订阅')}
        </button>
      </div>}
      {!posts && <div className="board-manage scroll" key={section}>
        {section==='rules' ? <RulesList/> : section==='events' ? <IncidentList/> : <TagList/>}
      </div>}
      <div
        hidden={!posts}
        className="board-posts scroll"
        ref={area}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!el.clientHeight) return;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (follow.current) offsets.delete(position);
          else offsets.set(position, el.scrollTop);
        }}
      >
        {b.items.map((p) => (
          <BoardPost
            key={p.messageId}
            post={p}
            quote={(r) => {
              quote(r);
              if (!phone && !isMobile(api.platform.kind)) field.current?.focus();
            }}
          />
        ))}
        {!b.items.length && <Empty>{tr("在这里分享进展或文件结论。用 @ 唤醒需要回应的成员。")}</Empty>}
      </div>
      <div className="board-footer" hidden={!posts}>
        <div className={'composer' + (decision ? ' mandate-mode' : '')}>
          {reply && (
            <div className="preface">
              <span className="clip">
                {source ? memberName(home, source.senderId) + ' · ' + source.text : tr('引用已失效')}
              </span>
              <Icon label={tr("取消引用")} icon={X} onClick={() => quote(undefined)} />
            </div>
          )}
          {picking && (
            <div className="mention-options" onMouseDown={retainFocus}>
              {phone ? <MentionStrip key={people.map(m => m.id).join(':')} loop={people.length > 3}>
                {choices}
              </MentionStrip> : choices}
              {choose && <Icon label={tr("完成提及")} icon={Check} onClick={() => pick(false)} />}
            </div>
          )}
          {hasAttributes&&!decision&&<AttributesLine attributes={attributes}/>}
          {voice.strip}
          <textarea
            ref={field}
            aria-label={tr("共享板消息")}
            maxLength={4000}
            rows={2}
            placeholder={decision ? tr('写下新的全队决定…') : tr('发到共享板…')}
            value={voice.text}
            readOnly={voice.active}
            onChange={(e) => client.draft(key, e.target.value, draft?.quotes)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !matchMedia('(pointer: coarse)').matches
              ) {
                e.preventDefault();
                publish();
              }
            }}
          />
          <div className="row">
            {!decision && <Icon label={tr("提及团队成员")} icon={AtSign} onMouseDown={retainFocus} onClick={() => pick(!choose)} />}
            {supported&&!decision&&<Icon label={tr('消息属性与标签')} icon={Tags} aria-pressed={hasAttributes}
               onClick={()=>open({kind:'postAttributes',value:attributes??{},save:a=>client.boardAttributes(key,a)})}/>}
            <button className="compact-action" aria-pressed={decision} onClick={() => decide(!decision)}>
              <Star size={14} />
              {decision ? tr('作为全队决定') : tr('全队决定')}
            </button>
            <span className="fill" />
            {voice.button}
            <button
              className="send"
              aria-label={decision ? tr('发布决定') : tr('发布消息')}
              disabled={voice.active || !online || busy || !text.trim() || (!!reply && !source)}
              onClick={publish}
            >
              <ArrowUp size={18} />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export function Subscription() {
  const { data, current, project, home, api, back } = useUI();
  const sub = data.board?.subscription;
  const [mode, change] = useState<string>(sub?.mode ?? 'always'),
    [wake, setWake] = useState(sub?.wake ?? true);
  const [author, filter] = useState(sub?.author ?? '');
  const [types, set] = useState(sub?.types ?? ['message', 'decision']);
  const { busy, run } = useAction();
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await api.post('postBoard', {
            kind: 'subscribe',
            sessionId: current?.sessionId,
            projectId: project?.id,
            mode,
            wake,
            types: types.length ? types : undefined,
            author: author || undefined,
          });
          back();
        }, tr('订阅已更新'));
      }}
    >
      <div className="row">
        <Avatar member={current} />
        {current?.name} · {project?.name}
      </div>
      <Field label={tr("接收频率")} hint={tr("手动设置后，此成员不能自行覆盖该订阅。")}>
        <select value={mode} onChange={(e) => change(e.target.value)}>
          <option value="always">{tr("持续订阅")}</option>
          <option value="once">{tr("仅下一次")}</option>
          <option value="off">{tr("关闭订阅")}</option>
        </select>
      </Field>
      {mode !== 'off' && (
        <>
          <div className="wrap">
            {[
              ['message', tr('普通消息')],
              ['decision', tr('全队决定')],
              ['result', tr('成果')],
              ['exception', tr('异常')],
            ].map(([v, t]) => (
              <label key={v} className="check">
                <input
                  type="checkbox"
                  checked={types.includes(v)}
                  onChange={() =>
                    set((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]))
                  }
                />
                {t}
              </label>
            ))}
          </div>
          <Field label={tr("来源")}>
            <select value={author} onChange={(e) => filter(e.target.value)}>
              <option value="">{tr("所有人")}</option>
              <option value="user">{tr("仅我")}</option>
              {home.members
                .filter((m) => m.scope.kind === 'project' && m.scope.id === project?.id)
                .map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </Field>
          <label className="check">
            <input type="checkbox" checked={wake} onChange={(e) => setWake(e.target.checked)} />
            {tr("有匹配消息时唤醒")} {current?.name}
          </label>
        </>
      )}
      <Footer busy={busy} disabled={mode !== 'off' && !types.length} />
    </form>
  );
}
