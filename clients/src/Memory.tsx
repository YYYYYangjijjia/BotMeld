import { tr } from './locale.ts';
import { useState } from 'react';
import { BookOpen, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAction, useRead, useUI } from './context.ts';
import { Empty, Field, Icon, Loading, Time } from './shared.tsx';

type Note = { id: string; text: string; version: number; updatedAt: number };

export function Memory() {
  const { project, bot, api, online, open } = useUI();
  const subject = project ? { projectId: project.id } : { botId: bot!.id };
  const query = useRead('memory:' + JSON.stringify(subject), () => api.call('memory', subject), true);
  const { run, busy } = useAction();
  const [draft, edit] = useState<{ note?: Note; text: string }>();
  const notes = query.value?.items;
  const note = draft?.note;
  const changed = note && !notes?.some((r) => r.id === note.id && r.version === note.version);
  return (
    <section className="group notes">
      <div className="section-title">
        <h3>
          <BookOpen size={16} />
          {project ? tr('项目记忆') : tr('成员记忆')}
        </h3>
        <button className="link" disabled={!!draft || !online} onClick={() => edit({ text: '' })}>
          <Plus size={14} />
          {tr("添加笔记")}
        </button>
      </div>
      <small>{tr("手动记录，跨设备同步。不会自动加入模型上下文。")}</small>
      {draft && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed || !draft.text.trim()) return;
            void run(async () => {
              await api.post('saveMemory', {
                ...subject,
                text: draft.text.trim(),
                memoryId: note?.id,
                version: note?.version,
              });
              edit(undefined);
              query.retry();
            }, tr('笔记已保存'));
          }}
        >
          <Field label={note ? tr('编辑笔记') : tr('新笔记')}>
            <textarea
              rows={4}
              value={draft.text}
              required
              maxLength={6000}
              disabled={busy}
              onChange={(e) => edit({ ...draft, text: e.target.value })}
            />
          </Field>
          {changed && <small className="caution">{tr("该笔记已变更，请复制草稿后重新打开。")}</small>}
          <div className="row">
            <button type="button" className="link" onClick={() => edit(undefined)}>
              {tr("取消")}
            </button>
            <button className="primary" disabled={!online || busy || changed || !draft.text.trim()}>
              {tr("保存笔记")}
            </button>
          </div>
        </form>
      )}
      {!notes ? (
        <Loading {...query} />
      ) : !notes.length && !draft ? (
        <Empty>{tr("还没有笔记")}</Empty>
      ) : (
        notes.map((n) => (
          <article key={n.id}>
            <p className="plain">{n.text}</p>
            <div className="row">
              <Time at={n.updatedAt} full />
              <span className="fill" />
              <Icon
                icon={Pencil}
                size={14}
                label={tr("编辑笔记")}
                disabled={!!draft || !online}
                onClick={() => edit({ note: n, text: n.text })}
              />
              <Icon
                icon={Trash2}
                size={14}
                label={tr("删除笔记")}
                disabled={!!draft || !online}
                onClick={() =>
                  open({
                    kind: 'confirm',
                    title: tr('删除笔记？'),
                    description: n.text,
                    action: tr('删除'),
                    danger: true,
                    onConfirm: async () => {
                      await api.post('saveMemory', {
                        ...subject,
                        memoryId: n.id,
                        version: n.version,
                        remove: true,
                      });
                      query.retry();
                    },
                  })
                }
              />
            </div>
          </article>
        ))
      )}
    </section>
  );
}
