import { isMobile } from './platform.ts';
import { tr, translated } from './locale.ts';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Mic, Pause, Play, Square, X } from 'lucide-react';
import { type Member, type Project } from './api.ts';
import { useUI } from './context.ts';
import { Icon } from './shared.tsx';
import { PhoneVoice } from './PhoneVoice.tsx';
import { appendVoice, chord, insertVoice, voiceSettings } from './speech.ts';
import { canDictateOffline, recordVoice, warmSpeech, type Phase } from './recording.ts';
import { explain } from './errors.ts';
import './voice.css';

type Props = {
  input: RefObject<HTMLTextAreaElement | null>;
  draftKey: string;
  project?: Project;
  member?: Member;
  onlyFocused?: boolean;
  direct?: boolean;
  mobileSend?: () => void;
  disabled?: boolean;
};

function interrupted(reason: string) {
  return ['speech_device_limit','speech_provider_limited','speech_provider_busy','speech_audio_rate'].includes(reason)
    ? tr('{0} 已保留听写草稿。', explain(reason))
    : tr('听写中断，已保留未确认的文字');
}
const hints: Record<Phase, string> = translated({
  starting: '正在连接',
  recording: '听写中',
  paused: '已暂停',
  finishing: '等待定稿',
});
type Active = ReturnType<typeof recordVoice> & { interrupted: boolean; held?: string; auto: boolean; stopping?: boolean };

export function useVoice({
  input,
  draftKey,
  member,
  project,
  onlyFocused,
  direct,
  disabled,
  mobileSend,
}: Props) {
  const { api, data, client, home, open, online, notifyError, say } = useUI();
  const mobile = !!mobileSend;
  const device = data.account?.deviceId ?? '';
  const target = member?.sessionId ?? data.selected;
  const draft = data.drafts[draftKey];
  const files = target ? data.staged[target] : undefined;
  const [preview, set] = useState<{ phase: Phase; text: string; levels: number[] }>();
  const current = useRef<Active | undefined>(undefined);
  const selection = useRef<{
    field: HTMLTextAreaElement;
    key: string;
    value: string;
    from: number;
    to: number;
    scroll: boolean;
  } | undefined>(undefined);
  const supported = !!home.speech && !!api.platform.voice;
  const preferences = voiceSettings(device);
  const available = online || canDictateOffline(api, {
    deviceId: device, route: preferences.route, projectId: project?.id,
  });
  useEffect(() => {
    if (!supported || !device || !online || disabled || !preferences.consent || !api.platform.speechKey) return;
    return warmSpeech(api, { deviceId: device, route: preferences.route, projectId: project?.id });
  }, [api, device, data.scopeVersion, supported, online, disabled, preferences.consent, preferences.route, project?.id]);
  const stop = (auto: boolean) => {
    const capture = current.current;
    if (capture && !capture.stopping) {
      capture.stopping = true;
      capture.held = undefined;
      capture.auto = auto;
      capture.finish();
    }
  };
  const start = (code?: string, provisional = false) => {
    const field = input.current;
    if (!supported || !available || disabled || !field || field.disabled || field.readOnly || current.current)
      return;
    const pref = voiceSettings(device);
    if (!pref.consent) {
      open({ kind: 'voice' });
      return;
    }
    const before = draft?.text ?? '';
    const from = field.selectionStart,
      to = field.selectionEnd;
    const insert = (text: string) => insertVoice(before, from, to, text);
    const original = data.account?.deviceId;
    const names = project
      ? [
          project.name,
          ...home.members
            .filter((m) => m.scope.kind === 'project' && m.scope.id === project.id && !m.archived)
            .map((m) => m.name),
        ]
      : member && !member.quick
        ? [member.name]
        : [];
    const fileNames = files?.map((f) => f.file.name.replace(/\.[^.]+$/, '')) ?? [];
    if (mobile) field.blur();
    else if (!isMobile(api.platform.kind)) field.focus({ preventScroll: true });
    try {
      const capture: Active = {
        interrupted: !online,
        held: code && pref.mode === 'hold' ? code : undefined,
        auto: false,
        ...recordVoice(api, {
          provisional,
          offline: !online,
          deviceId: device,
          route: pref.route,
          projectId: project?.id,
          names,
          files: fileNames,
          change: (phase, peak, text) => {
            set((p) => ({
              phase,
              text: mobile ? text : insert(text),
              levels: [...(p?.levels.slice(mobile ? -24 : -11) ?? []), Math.min(1, peak * 3)],
            }));
          },
          done: (text, reason) => {
            const live = client.snapshot();
            if (current.current !== capture) return;
            const auto = current.current.auto && !capture.interrupted;
            current.current = undefined;
            set(undefined);
            if (mobileSend) {
              if (reason === 'discard' || live.account?.deviceId !== original) return;
              if (text.trim()) {
                // Keep partial text on interruptions in its original conversation.
                // The live draft still owns the quote and any pasted material.
                const latest = live.drafts[draftKey];
                const full = appendVoice(latest?.text ?? '', text);
                client.draft(draftKey, full, latest?.quotes, latest?.paste);
                if (reason) say(interrupted(reason));
                else if (full.length > field.maxLength) say(tr('草稿超出长度限制，请删减后发送'));
                else if (auto) {
                  if (
                    latest === draft &&
                    target &&
                    live.selected === target &&
                    live.status === 'ready' &&
                    live.staged[target] === files &&
                    document.hasFocus() &&
                    !document.hidden &&
                    !field.closest('[inert]') &&
                    !document.querySelector('dialog[open]')
                  ) {
                    mobileSend();
                  } else say(tr('草稿已更新，请确认后发送'));
                }
                return;
              }
            }
            if (
              live.account?.deviceId !== original ||
              live.drafts[draftKey] !== draft ||
              live.selected !== target
            )
              return;
            if (reason === 'discard') {
              selection.current = { field, key: draftKey, value: before, from, to, scroll: false };
              return;
            }
            const full = insert(text);
            if (text.trim()) {
              const within = full.length <= field.maxLength;
              if (
                within &&
                !reason &&
                pref.autoSend &&
                auto &&
                direct &&
                target &&
                !draft &&
                !files?.length &&
                !live.staged[target]?.length &&
                live.status === 'ready' &&
                document.hasFocus() &&
                !document.querySelector('dialog[open]') &&
                live.home?.members.some(
                  (m) => m.sessionId === target && !m.taskId && (!m.archived || m.quick),
                )
              ) {
                client.enqueue(target, full.trim());
              } else {
                const end = from + text.length;
                selection.current = { field, key: draftKey, value: full, from: end, to: end, scroll: true };
                client.draft(draftKey, full, draft?.quotes, draft?.paste);
                if (!within) say(tr('草稿超出长度限制，请删减后发送'));
                if (reason) say(interrupted(reason));
              }
            } else if (reason && reason !== 'speech_cancelled') {
              if (reason === 'speech_not_configured' || reason === 'speech_disabled') open({ kind: 'voice' });
              else notifyError(reason);
            }
          },
        }),
      };
      current.current = capture;
      set({ phase: 'starting', text: mobile ? '' : before, levels: [] });
      if (mobile) api.platform.haptic?.();
    } catch (e) {
      notifyError(e);
    }
  };
  useLayoutEffect(() => {
    return () => {
      const capture = current.current;
      if (capture) {
        capture.abort(mobile ? 'speech_cancelled' : 'discard');
        current.current = undefined;
      }
    };
  }, [target, draftKey, mobile ? undefined : draft, device, mobile]);
  useLayoutEffect(() => {
    if (current.current && !online) current.current.interrupted = true;
    if (
      current.current &&
      (!available || disabled || !supported || (mobile && input.current?.closest('[inert]')))
    )
      current.current.abort('speech_cancelled');
  });
  useLayoutEffect(() => {
    const field = input.current;
    if (preview) {
      if (field) field.scrollTop = field.scrollHeight;
      return;
    }
    // Restore in the same commit that makes the textarea editable. A frame
    // callback could overwrite the user's next selection or delete operation.
    const saved = selection.current;
    selection.current = undefined;
    if (!saved || saved.key !== draftKey || saved.field !== field || field.value !== saved.value) return;
    field.setSelectionRange(saved.from, saved.to);
    if (saved.scroll) field.scrollTop = field.scrollHeight;
  }, [preview?.text, input, draftKey]);
  useLayoutEffect(() => {
    if (!supported) return;
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (current.current && ['Escape', 'Enter'].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') current.current.abort('discard');
        else stop(false);
        return;
      }
      if (mobile || document.querySelector('dialog[open]') || (e.repeat && !current.current)) return;
      const field = input.current;
      if (!field || !field.getClientRects().length) return;
      if (
        !current.current &&
        document.activeElement !== field &&
        (onlyFocused || document.activeElement?.matches('textarea,input,select,[contenteditable="true"]'))
      )
        return;
      const shortcut = voiceSettings(device).shortcut;
      if (!shortcut || chord(e) !== shortcut) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (current.current) stop(true);
      else start(e.code);
    }
    function up(e: KeyboardEvent) {
      const held = current.current?.held;
      if (held && (e.code === held || /^(Control|Shift|Alt)/.test(e.code))) {
        e.preventDefault();
        current.current!.held = undefined;
        stop(true);
      }
    }
    const back = (event: Event) => {
      if (!current.current) return;
      event.preventDefault();
      current.current.abort('discard');
    };
    const interrupt = () => current.current?.abort('speech_cancelled');
    const focus = (e: FocusEvent) => {
      if (
        current.current &&
        e.target instanceof Element &&
        !e.target.closest('.voice-room') &&
        !input.current?.closest('.composer')?.contains(e.target)
      )
        interrupt();
    };
    window.addEventListener('botmeldBack', back);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', interrupt);
    window.addEventListener('focusin', focus);
    return () => {
      window.removeEventListener('botmeldBack', back);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', interrupt);
      window.removeEventListener('focusin', focus);
    };
  });
  const ending = preview?.phase === 'finishing';
  return {
    text: (!mobile && preview ? preview.text : draft?.text) ?? '',
    active: !!preview,
    button:
      supported && mobile ? (
        <PhoneVoice
          key={draftKey}
          disabled={!available || !!disabled}
          hasDraft={!!(draft || (direct && files?.length))}
          preview={preview}
          prime={isMobile(api.platform.kind) && preferences.consent ? () => start(undefined,true) : undefined}
          start={() => current.current ? current.current.confirm() : start()}
          stop={stop}
          pause={() => current.current?.pause()}
          abort={(reason) => current.current?.abort(reason)}
          haptic={api.platform.haptic}
        />
      ) : supported && !preview ? (
        <Icon
          icon={Mic}
          label={tr('语音输入')}
          title={[tr('语音输入'), preferences.shortcut].filter(Boolean).join(' · ')}
          disabled={!available || disabled}
          onClick={() => start()}
          onContextMenu={(e) => {
            e.preventDefault();
            open({ kind: 'voice' });
          }}
        />
      ) : null,
    strip: !mobile && preview && (
      <div className="voice-controls">
        <Mic size={15} />
        <span role="status">{hints[preview.phase]}</span>
        <span className="voice-signal" aria-hidden="true">
          {preview.levels.map((x, i) => (
            <i key={i} style={{ height: 3 + 16 * x + 'px' }} />
          ))}
        </span>
        <span className="fill" />
        {!ending && preview.phase !== 'starting' && (
          <Icon
            icon={preview.phase === 'paused' ? Play : Pause}
            label={preview.phase === 'paused' ? tr('继续听写') : tr('暂停听写')}
            onClick={() => current.current?.pause()}
          />
        )}
        <Icon icon={X} label={tr('取消听写')} onClick={() => current.current?.abort('discard')} />
        <Icon icon={Square} label={tr('结束听写')} disabled={ending} onClick={() => stop(true)} />
      </div>
    ),
  };
}
