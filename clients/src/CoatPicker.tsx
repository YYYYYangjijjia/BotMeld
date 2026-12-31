import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Pipette, RotateCcw } from 'lucide-react';
import type { Member, Prop } from './api.ts';
import { useUI } from './context.ts';
import { tr } from './locale.ts';
import { Avatar } from './shared.tsx';
import { toHex, toHSV } from './coatColor.ts';
import { itemTone, type Mood } from './portraits.ts';
import './coat-picker.css';

type Props = {
  pet: Member['pet'];
  prop?: Prop;
  mood?: Mood;
  accessory?: boolean;
  change: (hex: string) => void;
};

export function CoatPicker(props: Props) {
  const { client } = useUI();
  const [open, show] = useState(false);
  const { pet, mood, change, accessory } = props;
  const initial = accessory ? itemTone(pet) : pet.color;
  const title = tr(accessory ? '自选配饰色' : mood ? '自选颜色' : '头像颜色');
  const content = (
    <>
      {mood && <Pipette size={15} />}
      <span style={{ backgroundColor: initial }} />
      {mood && <code>{initial.toUpperCase()}</code>}
    </>
  );
  if (client.api.platform.kind !== 'android')
    return (
      <label className="tint" data-hint={mood ? title : tr('自定义颜色')}>
        {content}
        <input type="color" aria-label={title} value={initial} onChange={(e) => change(e.target.value)} />
      </label>
    );
  return (
    <>
      <button
        type="button"
        className="tint"
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => show(true)}
      >
        {content}
      </button>
      {open && createPortal(<ColorDialog {...props} initial={initial} dismiss={() => show(false)} />, document.body)}
    </>
  );
}

const swatches = ['#FFF9F3', '#C6C5D5', '#333042', '#F796A8', '#FFBE76', '#84D5B9', '#74A9F8', '#B197F4'];
const unit = (value: number) => Math.max(0, Math.min(1, value));

function ColorDialog({
  pet, mood, prop, change, accessory, initial, dismiss,
}: Props & { initial: string; dismiss: () => void }) {
  const title = tr(accessory ? '自选配饰色' : '自选颜色');
  const modal = useRef<HTMLDialogElement>(null);
  const [hsv, set] = useState(() => toHSV(initial));
  const { h, s, v } = hsv;
  const color = toHex(hsv);
  const theta = (h * Math.PI) / 180;
  useLayoutEffect(() => {
    const node = modal.current!;
    node.showModal();
    return () => node.close();
  }, []);
  // Start from a visible colour if the original coat has no hue.
  function hue(next: number) {
    set((prev) => ({
      ...prev,
      h: (next + 360) % 360,
      ...(!prev.s || !prev.v ? { s: 0.54, v: 0.94 } : {}),
    }));
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary) return;
    const el = e.currentTarget;
    if (e.type === 'pointerdown') el.setPointerCapture(e.pointerId);
    else if (!el.hasPointerCapture(e.pointerId)) return;
    const box = el.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width,
      y = (e.clientY - box.top) / box.height;
    if (el.classList.contains('coat-ring')) {
      if (Math.hypot(x - 0.5, y - 0.5) > 0.34) hue((Math.atan2(x - 0.5, 0.5 - y) * 180) / Math.PI);
    } else set((prev) => ({ ...prev, s: unit(x), v: unit(1 - y) }));
  }
  const close = () => modal.current?.close();
  return (
    <dialog
      ref={modal}
      className="coat-picker"
      aria-label={title}
      onClose={dismiss}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      }}
    >
      <div className="coat-content">
        <div className="coat-preview">
          <Avatar
            pet={accessory ? { ...pet, itemColor: color, itemFollow: undefined } : { ...pet, color }}
            mood={mood}
            prop={prop}
            size={74}
          />
          <div>
            <strong>{title}</strong>
            <div className="coat-comparison">
              <i style={{ background: initial }} />
              <ArrowRight size={14} />
              <i style={{ background: color }} />
              <code>{color}</code>
            </div>
          </div>
          <button type="button" aria-label={tr('还原颜色')} onClick={() => set(toHSV(initial))}>
            <RotateCcw size={18} />
          </button>
        </div>
        <div className="coat-wheel">
          <div className="coat-ring" onPointerDown={drag} onPointerMove={drag}>
            <i
              style={{
                left: 50 + 44 * Math.sin(theta) + '%',
                top: 50 - 44 * Math.cos(theta) + '%',
              }}
            />
          </div>
          <div
            className="coat-square"
            onPointerDown={drag}
            onPointerMove={drag}
            style={{ backgroundColor: 'hsl(' + h + ' 100% 50%)' }}
          >
            <i
              style={{
                left: s * 100 + '%',
                top: (1 - v) * 100 + '%',
                background: color,
              }}
            />
          </div>
          {(['h', 's', 'v'] as const).map((key, i) => (
            <input
              key={key}
              type="range"
              min={0}
              max={key === 'h' ? 359 : 100}
              value={Math.round(key === 'h' ? h % 360 : hsv[key] * 100)}
              aria-label={tr((['色相', '饱和度', '明度'] as const)[i]!)}
              onChange={(e) => {
                const n = e.target.valueAsNumber;
                if (key === 'h') hue(n);
                else set({ ...hsv, [key]: n / 100 });
              }}
            />
          ))}
        </div>
        <div className="coat-swatches">
          {swatches.map((hex) => (
            <button
              type="button"
              key={hex}
              aria-label={tr(accessory ? '配饰色 ' : '毛色 ') + hex}
              aria-pressed={hex === color}
              onClick={() => set(toHSV(hex))}
            >
              <i style={{ background: hex }} />
            </button>
          ))}
        </div>
        <div className="coat-actions">
          <button type="button" className="secondary" onClick={close}>
            {tr('取消')}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              change(color);
              close();
            }}
          >
            {tr('完成')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
