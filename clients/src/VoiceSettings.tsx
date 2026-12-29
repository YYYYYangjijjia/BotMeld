import { isMobile } from './platform.ts';
import { value } from './api.ts';
import { checkDictation, forgetSpeech } from './recording.ts';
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
  voiceRoute,
  type VoiceRoute,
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
            : isMobile(api.platform.kind)?tr('轻触持续听写，长按说话') : [key.mode === 'hold' ? tr('按住说话') : tr('按键切换'), key.shortcut].filter(Boolean).join(' · ')
      }
      onClick={() => open({ kind: 'voice', projectId, service })}
    />
  );
}

const routeLabel = (route: VoiceRoute) => route === 'local' ? tr('使用本机密钥（直连）')
  : route === 'synced' ? tr('配置 / 同步 Server 密钥（直连）') : tr('使用 Server 密钥（转发）');

export function DeviceVoiceLink() {
  const { data, open, api } = useUI();
  const deviceId = data.account!.deviceId;
  const pref = voiceSettings(deviceId);
  const keyring = api.platform.speechKey;
  const local = !!keyring && pref.route === 'local';
  const { value: status, error } = useRead('speech:', () => api.call('speech', { kind: 'status' }), false, !local);
  const route = local ? 'local' : status && voiceRoute(pref.route, status, !!keyring);
  const synced = route === 'synced' && status?.enabled;
  const key = useRead('speech-key:' + deviceId + ':' + route + ':' + status?.revision, async () =>
    value(await keyring!(local ? { op: 'has', deviceId } : { op: 'hasSynced', deviceId, revision: status!.revision })),
    false, local || !!synced);

  function keyStatus() {
    if (local || synced) {
      if (key.error) return tr('暂不可用');
      if (key.value === undefined) return tr('正在检查');
      if (local) return key.value ? tr('本机密钥已设置') : tr('未配置密钥');
      return key.value ? tr('密钥已同步') : tr('密钥待同步');
    }
    if (error) return tr('暂不可用');
    if (!status) return tr('正在检查');
    if (!status.configured) return tr('Server 未配置密钥');
    return status.enabled ? tr('Server 密钥已配置') : tr('Server 听写已停用');
  }
  const detail = keyStatus();
  return (
    <section>
      <h3>{tr('本设备语音输入')}</h3>
      <Row icon={Mic} titleText={route ? routeLabel(route) : tr('语音转写方式')}
        detail={pref.consent ? detail : [detail, tr('听写未开启')].join(' · ')}
        onClick={() => open({ kind: 'voice' })} />
    </section>
  );
}

function KeyboardOptions({ status }: { status: SpeechStatus }) {
  const { data, open, back, api } = useUI();
  const phone=isMobile(api.platform.kind);
  const device = data.account!.deviceId;
  const [pref, set] = useState(() => voiceSettings(device));
  const localKey = useRef<HTMLInputElement>(null);
  const [remove, setRemove] = useState(false);
  const keyring = api.platform.speechKey;
  const local = useRead('speech-key:' + device, async () =>
    value(await keyring!({ op: 'has', deviceId: device })), false, !!keyring);
  const route = voiceRoute(pref.route, status, !!keyring);
  const [capture, listen] = useState(false);
  const [invalid, issue] = useState(false);
  const { busy, run } = useAction();
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          if (keyring) {
            const apiKey = localKey.current?.value.trim();
            if (route === 'local' && apiKey) {
              if (!/^[!-~]{8,512}$/.test(apiKey)) throw Error('speech_invalid_settings');
              value(await keyring({ op: 'save', deviceId: device, apiKey }));
              localKey.current!.value = '';
            } else if (route === 'local' && !local.value) throw Error('speech_not_configured');
            if (route === 'synced' && pref.consent && status.enabled)
              value(await keyring({ op: 'sync', deviceId: device, revision: status.revision }));
            else value(await keyring({ op: 'forget', deviceId: device }));
            if (remove && route !== 'local') value(await keyring({ op: 'clear', deviceId: device }));
          }
          forgetSpeech(api);
          setVoiceSettings(device, { ...pref, route: pref.route ? route : undefined });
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
        {keyring && <>
          <Field label={tr('语音转写方式')}>
            <select aria-label={tr('语音转写方式')} value={route} disabled={busy}
              onChange={e => {
                setRemove(false);
                set({ ...pref, route: e.target.value as VoiceRoute });
              }}>
              {status.manage && status.syncAvailable &&
                <option value="synced">{routeLabel('synced')}</option>}
              <option value="local">{routeLabel('local')}</option>
              <option value="relay">{routeLabel('relay')}</option>
            </select>
          </Field>
          {route === 'synced' && <small>{tr('自动同步豆包语音密钥，加密保存在本机。')}</small>}
          {route === 'local' && (
            <Field label={tr('本机语音 API Key')} hint={tr('仅保存在本机，解绑时移除。无需在 Server 配置密钥。')}>
              <input type="password" ref={localKey} maxLength={512} minLength={8} autoComplete="new-password"
                required={!local.value} placeholder={local.value ? tr('已设置 · 留空保留原密钥') : tr('填写火山引擎 API Key')} />
            </Field>
          )}
          {local.error && <small role="alert">{local.error}</small>}
          {route !== 'local' && local.value && (
            <label className="setting voice-choice">
              <span>{tr('保存时删除本机语音密钥')}</span>
              <input type="checkbox" checked={remove} onChange={e => setRemove(e.target.checked)} />
            </label>
          )}
        </>}
        <small>{route === 'relay'
          ? tr("仅在你开始听写时开启麦克风。音频和启用的热词经 Server 发往豆包，BotMeld 不保存录音。")
          : tr('听写时，本机将音频和启用的热词直接发往豆包。BotMeld 不保存录音。')}</small>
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
  const { api, open, home, back, data } = useUI();
  const { busy, run } = useAction();
  const secret = useRef<HTMLInputElement>(null);
  const access = useRef<HTMLInputElement>(null);
  const privateKey = useRef<HTMLInputElement>(null);
  const [iamSource, setIamSource] = useState(status.iam?.source ?? 'off');
  const [iamProject, setIamProject] = useState(status.iam?.project ?? 'default');
  const [test, setTest] = useState<SpeechStatus['iamTest']>();
  const retained = status.iam?.source === 'dedicated';
  const iamInput = () => {
    if (iamSource === 'off') return { source: iamSource };
    const accessKey = access.current?.value.trim();
    const secretKey = privateKey.current?.value.trim();
    if (iamSource === 'dedicated' && (!retained || status.iam?.needsKeys || accessKey || secretKey) && !(accessKey && secretKey))
      throw Error('speech_iam_pair');
    const project = iamProject.trim();
    if (!/^[\p{L}\p{N}._-]{1,128}$/u.test(project)) throw Error('speech_iam_project');
    const voiceKey = secret.current?.value.trim();
    if (voiceKey && (voiceKey === accessKey || voiceKey === secretKey)) throw Error('speech_invalid_settings');
    return {
      source: iamSource, project,
      ...(iamSource === 'dedicated' && accessKey && secretKey ? { accessKey, secretKey } : {}),
    };
  };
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
                  ...(status.iam && (iamSource !== status.iam.source || iamProject.trim() !== status.iam.project ||
                    access.current?.value || privateKey.current?.value) && { iam: iamInput() }),
                },
          );
          forgetSpeech(api);
          if (secret.current) secret.current.value = '';
          if (access.current) access.current.value = '';
          if (privateKey.current) privateKey.current.value = '';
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
      {!projectId && editable && status.iam && (
        <section className="voice-iam" onChange={() => setTest(undefined)}>
          <h3>{tr('火山引擎 · 语音包与余额')}</h3>
          <Field label={tr('凭据来源')} hint={tr('用于查询语音包、语音账单和账户余额，不影响听写或豆包搜索。')}>
            <select value={iamSource} disabled={busy}
              onChange={e => setIamSource(e.target.value as typeof iamSource)}>
              <option value="off">{tr('不查询')}</option>
              <option value="shared" disabled={!status.iam.sharedAvailable}>
                {status.iam.sharedAvailable ? tr('复用 Server 的火山引擎 IAM') : tr('Server 未配置共享 IAM')}
              </option>
              <option value="dedicated">{tr('使用语音监控专用 IAM')}</option>
            </select>
          </Field>
          {retained && iamSource !== 'dedicated' && <small className="caution">
            {tr('保存后将移除语音监控专用凭据。')}
          </small>}
          {iamSource !== 'off' && <>
            <Field label={tr('火山项目名')} hint={tr('与听写 API Key 所属的火山项目一致。')}>
              <input required maxLength={128} value={iamProject} autoCapitalize="none" spellCheck={false}
                disabled={busy} onChange={e => setIamProject(e.target.value)} />
            </Field>
            {iamSource === 'dedicated' && <>
              {status.iam.needsKeys && <small className="caution">
                {tr('无法读取已保存的查询凭据。请恢复 Server 凭据库或重新填写两项密钥。听写仍可使用。')}
              </small>}
              <Field label="Access Key ID">
                <input type="password" ref={access} required={!retained} autoComplete="new-password"
                  placeholder={retained && !status.iam.needsKeys ? tr('已设置 · 留空保留原密钥') : undefined}
                  disabled={busy} minLength={8} maxLength={512} spellCheck={false} />
              </Field>
              <Field label="Secret Access Key" hint={tr('密钥只提交给自己的 Server。保存后不会回显。')}>
                <input type="password" ref={privateKey} required={!retained} autoComplete="new-password"
                  placeholder={retained && !status.iam.needsKeys ? tr('已设置 · 留空保留原密钥') : undefined}
                  disabled={busy} minLength={8} maxLength={512} spellCheck={false} />
              </Field>
            </>}
            <button className="secondary" type="button"
              disabled={busy || !iamProject.trim() || (iamSource === 'shared' && !status.iam.sharedAvailable)}
              onClick={() => void run(async () => {
                setTest(undefined);
                const result = await api.call('speech', { kind:'testIam', revision, iam:iamInput() });
                setTest(result.iamTest);
              })}>{tr('测试用量查询')}</button>
            {test && <small role="status">
              {test.pack === 'verified' ? tr('语音包查询成功') : test.pack === 'none' ? tr('未查到有效的语音时长包')
                : test.pack === 'denied' ? tr('缺少语音包查询权限') : tr('语音包余量暂不可用')}
              {' · '}{test.balance ? tr('余额查询成功') : tr('账户余额读取失败')}
            </small>}
          </>}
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
                  description: tr('移除后，使用 Server 密钥的设备将暂停听写。本机密钥和已生成的文字不受影响。'),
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
                    forgetSpeech(api);
                    if (api.platform.speechKey)
                      value(await api.platform.speechKey({ op: 'forget', deviceId: data.account!.deviceId }));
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
