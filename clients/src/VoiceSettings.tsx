import { checkDictation } from './recording.ts';
import { tr } from './locale.ts';
import { useRef, useState } from 'react';
import { AudioLines, Keyboard, Mic, RotateCcw } from 'lucide-react';
import { useAction, useRead, useUI } from './context.ts';
import { Footer, Field, Row, Icon, Loading } from './shared.tsx';
import {
  availableChord,
  chord,
  initialVoice,
  setVoiceSettings,
  voiceSettings,
  type SpeechStatus,
} from './speech.ts';

type Options = { projectId?: string; service?: boolean };
const state = (status?: SpeechStatus) =>
  !status ? tr('正在检查') : !status.configured ? tr('未配置密钥') : status.enabled ? tr('已启用') : tr('已停用');
export function VoiceLink({ projectId, service }: Options) {
  const { home, data, open, api } = useUI();
  const { value, error } = useRead(
    'voice-link',
    () => api.call('speech', { kind: 'status' }),
    true,
    !!service && !!home.speech,
  );
  if (!home.speech) return null;
  const key = voiceSettings(data.account!.deviceId);
  return (
    <Row
      icon={projectId ? AudioLines : Mic}
      titleText={projectId ? tr('项目热词') : service ? tr('豆包流式语音识别') : tr('语音输入')}
      detail={
        projectId
          ? tr('专用词汇与文件名')
          : service
            ? (error ?? state(value))
            : api.platform.kind==='ios'?tr('轻触持续听写，长按说话') : [key.mode === 'hold' ? tr('按住说话') : tr('按键切换'), key.shortcut].filter(Boolean).join(' · ')
      }
      onClick={() => open({ kind: 'voice', projectId, service })}
    />
  );
}

function KeyboardOptions({ status }: { status: SpeechStatus }) {
  const { data, open, back, api } = useUI();
  const phone=api.platform.kind==='ios';
  const device = data.account!.deviceId;
  const [pref, set] = useState(() => voiceSettings(device));
  const [capture, listen] = useState(false);
  const [invalid, issue] = useState(false);
  const { busy, run } = useAction();
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          setVoiceSettings(device, pref);
          back();
        }, tr('已保存语音偏好'));
      }}
    >
      <section>
        <Row
          icon={AudioLines}
          titleText={tr("豆包流式语音识别")}
          detail={state(status)}
          onClick={() => open({ kind: 'voice', service: true })}
        />
        <label className="setting voice-choice">
          <span>{tr("允许此设备听写")}</span>
          <input
            type="checkbox"
            role="switch"
            checked={pref.consent}
            onChange={(e) => set({ ...pref, consent: e.target.checked })}
          />
        </label>
        <small>{tr("仅在你开始听写时开启麦克风。音频和启用的热词经 Server 发往豆包，BotMeld 不保存录音。")}</small>
      </section>
      <section>
        {!phone&&<>
        <h3>{tr("键盘快捷键")}</h3>
        <div className="row voice-key">
          <button
            type="button"
            className="secondary"
            aria-label={tr("修改语音快捷键")}
            aria-pressed={capture}
            onClick={() => {
              listen(true);
              issue(false);
            }}
            onBlur={() => listen(false)}
            onKeyDown={(e) => {
              if (!capture || e.key === 'Tab') return;
              e.preventDefault();
              e.stopPropagation();
              if (e.key === 'Escape') {
                listen(false);
                issue(false);
                return;
              }
              if (e.key === 'Backspace' || e.key === 'Delete') {
                listen(false);
                issue(false);
                set({ ...pref, shortcut: '' });
                return;
              }
              if (['Control', 'Shift', 'Meta', 'Alt'].includes(e.key) || e.repeat) return;
              if (!availableChord(e.nativeEvent)) {
                issue(true);
                return;
              }
              set({ ...pref, shortcut: chord(e.nativeEvent) });
              listen(false);
              issue(false);
            }}
          >
            <Keyboard size={16} />
            {capture ? tr('按下新的组合键') : pref.shortcut || tr('未设置')}
          </button>
          <Icon
            icon={RotateCcw}
            label={tr("恢复默认快捷键")}
            onClick={() => {
              set({ ...pref, shortcut: initialVoice.shortcut });
              issue(false);
            }}
          />
        </div>
        <small role={invalid ? 'alert' : undefined}>
          {invalid ? tr('此组合键不可用，请换一组。') : tr('仅在前台生效。按退格键清除，Esc 取消。')}
        </small>
        <label className="setting voice-choice">
          <span>{tr("触发方式")}</span>
          <select
            aria-label={tr("触发方式")}
            value={pref.mode}
            onChange={(e) => set({ ...pref, mode: e.target.value === 'hold' ? 'hold' : 'toggle' })}
          >
            <option value="hold">{tr("按住说话，松开结束")}</option>
            <option value="toggle">{tr("按一次开始，再按一次结束")}</option>
          </select>
        </label>
        <label className="setting voice-choice">
          <span>{tr("定稿后自动发送")}</span>
          <input
            type="checkbox"
            role="switch"
            checked={pref.autoSend}
            onChange={(e) => set({ ...pref, autoSend: e.target.checked })}
          />
        </label>
        <small>
          {tr("仅用于空白私聊。已有草稿、附件、任务干预、共享板和问题回答始终先保留文字。Enter 只写草稿，Esc 取消。")}
        </small>
        </>}
        {phone && <small>{tr('轻触持续听写，长按松开追加。长按后滑到左上取消本段，滑到右上发送全部。')}</small>}
      </section>
      <Footer busy={busy} disabled={invalid || capture} />
    </form>
  );
}

function ConnectionOptions({
  status,
  projectId,
  reload,
}: {
  status: SpeechStatus;
  projectId?: string;
  reload: () => void;
}) {
  const { api, open, home, back } = useUI();
  const { busy, run } = useAction();
  const secret = useRef<HTMLInputElement>(null);
  const [changedKey, setChangedKey] = useState(false);
  const [verified, setVerified] = useState(false);
  const [enabled, enable] = useState(status.enabled);
  const [delay, select] = useState(status.delay);
  const [hotwords, toggle] = useState(status.useHotwords);
  const [files, include] = useState(!!status.includeFilenames);
  const [draft, set] = useState(((projectId ? status.projectWords : status.hotwords) ?? []).join('\n'));
  const words = draft
    .split(/[\n,，]/u)
    .map((t) => t.trim())
    .filter(Boolean);
  const invalid = words.length > 32 || words.some((w) => [...w].length > 32 || /[\\/\p{C}]/u.test(w));
  const project = home.projects.find((p) => p.id === projectId);
  const revision = status.revision;
  const editable = status.manage;
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!editable || invalid) return;
        void run(async () => {
          const apiKey = secret.current?.value.trim();
          await api.call(
            'speech',
            projectId
              ? { kind: 'project', projectId, projectWords: words, includeFilenames: files, revision }
              : {
                  kind: 'settings',
                  revision,
                  enabled,
                  delay,
                  useHotwords: hotwords,
                  hotwords: words,
                  ...(apiKey ? { apiKey } : {}),
                },
          );
          if (secret.current) secret.current.value = '';
          back();
        }, tr('已保存语音设置'));
      }}
    >
      {projectId ? (
        <section>
          <h3>{project?.name}</h3>
          <label className="setting voice-choice">
            <span>{tr("使用待发文件名")}</span>
            <input
              type="checkbox"
              role="switch"
              disabled={!editable}
              checked={files}
              onChange={(e) => include(e.target.checked)}
            />
          </label>
          <small>{tr("仅取本项目本次附加文件的主文件名。不会上传文件内容和路径。")}</small>
        </section>
      ) : (
        <section>
          <h3>{tr("豆包 · Seed ASR 2.0")}</h3>
          <label className="setting voice-choice">
            <span>{tr("启用流式语音识别")}</span>
            <input
              type="checkbox"
              role="switch"
              disabled={!editable}
              checked={enabled}
              onChange={(e) => enable(e.target.checked)}
            />
          </label>
          {editable && status.source !== 'env' ? (
            <Field label="API Key" hint={tr("从豆包语音控制台的「概览 → API 接入」获取 API Key。保存后不会回显。")}>
              <input
                type="password"
                ref={secret}
                onChange={(e) => { setChangedKey(!!e.target.value.trim()); setVerified(false); }}
                maxLength={512}
                minLength={8}
                autoComplete="new-password"
                required={enabled && !status.configured}
                placeholder={status.configured ? tr('已设置 · 留空保留原密钥') : tr('填写火山引擎 API Key')}
              />
            </Field>
          ) : (
            <small>{status.source === 'env' ? tr('密钥由服务器环境提供') : state(status)}</small>
          )}
          {api.platform.voice && (
            <div className="setting voice-choice">
              <button type="button" className="link"
                disabled={busy || changedKey || !enabled || !status.enabled}
                onClick={() => void run(async () => {
                  setVerified(false);
                  await checkDictation(api);
                  setVerified(true);
                })}>
                {tr('测试已保存的密钥')}
              </button>
              <small role="status">{changedKey || !status.enabled || !enabled
                ? tr('启用并保存后可测试')
                : verified ? tr('已通过豆包认证') : tr('不录音，不发送热词')}</small>
            </div>
          )}
          <label className="setting voice-choice">
            <span>{tr("识别档位")}</span>
            <select
              aria-label={tr("识别档位")}
              disabled={!editable}
              value={delay}
              onChange={(e) => select(e.target.value === 'high' ? 'high' : 'medium')}
            >
              <option value="medium">{tr("均衡")}</option>
              <option value="high">{tr("精度优先")}</option>
            </select>
          </label>
          <small>{tr("直接使用豆包原生定稿，不额外改写文字。更改对所有配对设备生效。")}</small>
          <label className="setting voice-choice">
            <span>{tr("动态热词")}</span>
            <input
              type="checkbox"
              role="switch"
              disabled={!editable}
              checked={hotwords}
              onChange={(e) => toggle(e.target.checked)}
            />
          </label>
        </section>
      )}
      {(projectId || hotwords) && (
        <section>
          <Field
            label={projectId ? tr('项目热词') : tr('全局热词')}
            hint={
              invalid
                ? tr('最多 32 个词，每词不超过 32 字，不能包含路径。')
                : tr('每行一个。项目词、全局词、当前项目和成员名按顺序去重，最多使用 32 个。')
            }
          >
            <textarea
              rows={4}
              readOnly={!editable}
              maxLength={4096}
              value={draft}
              onChange={(e) => set(e.target.value)}
            />
          </Field>
          <small>{words.length} / 32</small>
        </section>
      )}
      {!editable ? (
        <small>{tr("仅管理设备可修改服务设置。")}</small>
      ) : (
        <Footer disabled={invalid} busy={busy}>
          {!projectId && status.source === 'file' && (
            <button
              type="button"
              className="link danger"
              onClick={() =>
                open({
                  kind: 'confirm',
                  title: tr('移除语音密钥'),
                  action: tr('移除'),
                  description: tr('移除后所有设备将暂停听写。已生成的文字不受影响。'),
                  danger: true,
                  onConfirm: async () => {
                    await api.call('speech', {
                      kind: 'settings',
                      enabled: false,
                      clearKey: true,
                      revision,
                      delay: status.delay,
                      useHotwords: status.useHotwords,
                      hotwords: status.hotwords,
                    });
                    reload();
                  },
                })
              }
            >
              {tr("移除密钥")}
            </button>
          )}
        </Footer>
      )}
    </form>
  );
}
export function VoiceSettings({ service, projectId }: Options) {
  const { api } = useUI();
  const { value, error, retry } = useRead(
    'speech:' + (projectId ?? ''),
    () => api.call('speech', { kind: 'status', projectId }),
    !service && !projectId,
  );
  if (!value) return <Loading error={error} retry={retry} />;
  if (service || projectId)
    return <ConnectionOptions key={value.revision} reload={retry} status={value} projectId={projectId} />;
  return <KeyboardOptions status={value} />;
}
