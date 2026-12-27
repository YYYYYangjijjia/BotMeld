import { AudioLines, Check, Pause, Play, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { tr } from './locale.ts';
import { voiceArc, voiceZone, type VoiceZone } from './speech.ts';
import type { Phase } from './recording.ts';

type Press = {
  id: number;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
  holding: boolean;
  zone: VoiceZone;
};
type Props = {
  disabled: boolean;
  hasDraft: boolean;
  preview?: { phase: Phase; text: string; levels: number[] };
  prime?: () => void;
  start: () => void;
  pause: () => void;
  stop: (send: boolean) => void;
  abort: (reason: 'speech_cancelled' | 'discard') => void;
  haptic?: () => void;
};

export function PhoneVoice({ disabled, hasDraft, preview, prime, start, pause, stop, abort, haptic }: Props) {
  const press = useRef<Press | undefined>(undefined);
  const pad = useRef<HTMLButtonElement>(null);
  const arcs = useRef<SVGSVGElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const [zone, select] = useState<VoiceZone>('keep');
  const [quick, hold] = useState(false);
  const clear = () => {
    clearTimeout(press.current?.timer);
    press.current = undefined;
  };
  useLayoutEffect(() => {
    const cancel = () => {
      clear();
      abort('speech_cancelled');
    };
    const visibility = () => {
      if (document.hidden) cancel();
    };
    // Prevent the compatibility click from landing on a newly revealed
    // pause, discard or chat control when WebKit retargets a touch.
    const button = pad.current!;
    const preventClick = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    button.addEventListener('touchend', preventClick, { passive: false });
    window.addEventListener('blur', cancel);
    window.addEventListener('pagehide', cancel);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clear();
      button.removeEventListener('touchend', preventClick);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pagehide', cancel);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  useLayoutEffect(() => {
    if (!preview || disabled) clear();
  }, [!!preview, disabled]);
  useLayoutEffect(() => {
    const el = transcript.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [preview?.text]);

  function down(e: PointerEvent<HTMLButtonElement>) {
    if (disabled || preview || press.current || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    const p: Press = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      holding: false,
      zone: 'keep',
      timer: setTimeout(() => {
        p.holding = true;
        hold(true);
        select('keep');
        start();
      }, 280),
    };
    press.current = p;
    // Acquire the local input on touch. The timer only distinguishes tap
    // from hold, and neither gesture may upload a cancelled press.
    if (prime) {
      hold(true);
      select('keep');
      prime();
    }
  }
  function hit(e: PointerEvent, p: Press) {
    const box = arcs.current?.getBoundingClientRect();
    if (!box) return 'keep';
    const zone = voiceZone(
      ((e.clientX - box.left) * 375) / box.width,
      ((e.clientY - box.top) * 180) / box.height,
      p.zone,
    );
    if (p.y - e.clientY >= 24) return zone;
    // Dismissing the keyboard can move the arcs below the starting point.
    // In that case require a deliberate lateral sweep into the chosen arc.
    const across = zone === 'send' ? e.clientX - p.x : p.x - e.clientX;
    return p.y < box.top + box.height / 2 && across >= 24 ? zone : 'keep';
  }
  function move(e: PointerEvent) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.holding) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 12) {
        clear();
        if (prime) abort('discard');
      }
      return;
    }
    const next = hit(e, p);
    if (p.zone !== next) {
      p.zone = next;
      select(next);
      haptic?.();
    }
  }
  function up(e: PointerEvent) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    clear();
    if (!p.holding) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 12) {
        hold(false);
        start();
      } else if (prime) abort('discard');
      return;
    }
    // A stray pointerup in the right arc must never initiate a send.
    const end = hit(e, p);
    if (end === 'cancel') abort('discard');
    else stop(end === 'send' && p.zone === 'send');
  }
  function interrupted(e: PointerEvent) {
    if (press.current?.id !== e.pointerId) return;
    clear();
    abort('speech_cancelled');
  }
  const phase = preview?.phase;
  const ending = phase === 'finishing';
  const paused = phase === 'paused';
  function hint() {
    if (ending) return tr('正在完成转写');
    if (phase === 'starting') return tr('正在连接');
    if (!quick) return paused ? tr('已暂停') : tr('持续听写');
    if (zone === 'cancel') return tr('松开取消本段');
    if (zone === 'send') return tr('松开发送全部');
    return hasDraft ? tr('松开追加') : tr('松开保留');
  }
  return (
    <>
      <button
        ref={pad}
        type="button"
        className="voice-pad"
        disabled={disabled}
        aria-description={tr('轻触持续听写，长按说话')}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={interrupted}
        onLostPointerCapture={interrupted}
        onContextMenu={(e) => e.preventDefault()}
        onClick={(e) => {
          // Keyboard and assistive technology activation has no pointer.
          if (!e.detail && !preview && !press.current) {
            hold(false);
            start();
          }
        }}
      >
        <AudioLines size={18} aria-hidden />
        {hasDraft ? tr('按住补充') : tr('按住说话')}
      </button>
      {preview &&
        createPortal(
          <div
            className="voice-room"
            data-zone={quick ? zone : 'keep'}
            role="dialog"
            aria-modal="true"
            aria-label={tr('语音输入')}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="voice-bubble">
              {preview.text && (
                <div ref={transcript} className="voice-transcript scroll">
                  {preview.text}
                </div>
              )}
              <div className="voice-meter" aria-hidden>
                {Array.from({ length: 25 }, (_, i) => (
                  <i key={i} style={{ height: 4 + 25 * (preview.levels.at(i - 25) ?? 0) }} />
                ))}
              </div>
            </div>
            {quick ? (
              <div className="voice-arcs">
                <svg ref={arcs} viewBox="0 0 375 180" preserveAspectRatio="none" aria-hidden>
                  <g fill="none" strokeWidth="62" strokeLinecap="round">
                    <path className="cancel-arc" d={voiceArc} />
                    <g transform="translate(375 0) scale(-1 1)">
                      <path className="send-arc" d={voiceArc} />
                    </g>
                  </g>
                  <path fill="var(--paper)" d="M0 126 Q187.5 46 375 126 V180 H0 Z" />
                </svg>
                <span className="voice-left">{tr('取消')}</span>
                <span className="voice-right">{tr('发送全部')}</span>
                <strong role="status">{hint()}</strong>
              </div>
            ) : (
              <div className="dictation-actions">
                <strong role="status">{hint()}</strong>
                <button type="button" onClick={() => abort('discard')}>
                  <X />
                  {tr('取消本段')}
                </button>
                <button type="button" disabled={ending || phase === 'starting'} onClick={pause}>
                  {paused ? <Play /> : <Pause />}
                  {paused ? tr('继续听写') : tr('暂停听写')}
                </button>
                <button type="button" disabled={ending || phase === 'starting'} onClick={() => stop(false)}>
                  <Check />
                  {tr('完成并追加')}
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
