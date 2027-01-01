import { tr, locale } from './locale.ts';
import { copyText } from './platform.ts';
import { onVisualChange, visualSnapshot } from './visualStore.ts';
import { useSyncExternalStore, type CSSProperties, memo, useId, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import {
  AppWindow,
  CornerDownRight,
  Asterisk,
  BookOpen,
  BriefcaseBusiness,
  Check,
  ChevronRight,
  ChevronLeft,
  ChevronUp,
  Sparkles,
  Contrast,
  Sun,
  Moon,
  CodeXml,
  Copy,
  Cpu,
  FileText,
  FlaskConical,
  Folder,
  Globe2,
  GraduationCap,
  Layers,
  LoaderCircle,
  Palette,
  type LucideIcon,
} from 'lucide-react';
import type { Member, Project, Prop } from './api.ts';
import { imageFor, missingImage, pets, type Mood } from './portraits.ts';
import { paletteRail } from './paletteRail.ts';
import { type Activity, themes as builtins, useUI } from './context.ts';

// The serving engine owns the quota, even when it offers another engine's models.
type EngineKey = NonNullable<Member['provider']> | 'codex';
const engineIcons: Record<EngineKey, LucideIcon> = {
  codex: CodeXml,
  claude: Asterisk,
  antigravity: Sparkles,
};
export function EngineIcon({ provider = 'codex', size = 16 }: { provider?: EngineKey; size?: number }) {
  const Glyph = Object.hasOwn(engineIcons, provider) ? engineIcons[provider] : Cpu;
  return <Glyph size={size} aria-hidden />;
}

export const projectIcons: Record<string, LucideIcon> = {
  folder: Folder,
  research: FlaskConical,
  books: BookOpen,
  code: CodeXml,
  design: Palette,
  briefcase: BriefcaseBusiness,
  writing: FileText,
  study: GraduationCap,
  web: Globe2,
  layers: Layers,
};
export function ProjectIcon({ p, size = 16 }: { p: Project; size?: number }) {
  const Glyph = p.icon && Object.hasOwn(projectIcons, p.icon) ? projectIcons[p.icon] : Folder;
  return <Glyph size={size} color={p.color} />;
}
// C1 liquid core and Nunito v32 outlines (Bot 800, Meld 600).
const MARK_BODY_D =
  'M11.26 20.20 C14.05 20.10 14.67 20.50 15.94 22.65 A6.80 6.80 0 1 0 22.20 12.41 C19.71 12.26 19.06 11.89 17.88 9.37 A7.60 7.60 0 1 0 11.26 20.20 Z';
const MARK_SPARK_D =
  'M16.4 11.4c.42 2.45 1.45 3.48 3.9 3.9-2.45.42-3.48 1.45-3.9 3.9-.42-2.45-1.45-3.48-3.9-3.9 2.45-.42 3.48-1.45 3.9-3.9Z';
const WORD_BOT_D =
  'M2.6 18.5Q1.6 18.5 1.1 18Q0.6 17.5 0.6 16.5L0.6 3.4Q0.6 2.4 1.1 1.9Q1.6 1.4 2.6 1.4L8.4 1.4Q10.2 1.4 11.5 2Q12.8 2.5 13.5 3.5Q14.1 4.5 14.1 5.8Q14.1 7.4 13.3 8.4Q12.4 9.5 10.9 9.9L10.9 9.5Q12.6 9.8 13.6 10.9Q14.6 11.9 14.6 13.7Q14.6 15.9 13 17.2Q11.4 18.5 8.7 18.5L2.6 18.5ZM4.2 15.7L8.2 15.7Q9.6 15.7 10.3 15.1Q11 14.6 11 13.4Q11 12.3 10.3 11.8Q9.6 11.2 8.2 11.2L4.2 11.2L4.2 15.7ZM4.2 8.4L7.8 8.4Q9.2 8.4 9.8 7.9Q10.5 7.4 10.5 6.3Q10.5 5.3 9.8 4.7Q9.2 4.2 7.8 4.2L4.2 4.2L4.2 8.4ZM22.4 18.8Q20.5 18.8 19.1 18Q17.6 17.2 16.9 15.8Q16.1 14.4 16.1 12.5Q16.1 11.1 16.5 10Q17 8.8 17.8 8Q18.6 7.2 19.8 6.8Q21 6.4 22.4 6.4Q24.3 6.4 25.7 7.1Q27.1 7.9 27.9 9.2Q28.7 10.6 28.7 12.5Q28.7 14 28.3 15.1Q27.8 16.3 27 17.1Q26.2 17.9 25 18.3Q23.8 18.8 22.4 18.8ZM22.4 16Q23.2 16 23.8 15.6Q24.3 15.2 24.7 14.5Q25 13.7 25 12.5Q25 10.8 24.3 9.9Q23.6 9.1 22.4 9.1Q21.6 9.1 21 9.5Q20.4 9.8 20.1 10.6Q19.8 11.3 19.8 12.5Q19.8 14.3 20.5 15.2Q21.2 16 22.4 16ZM36.3 18.8Q34.7 18.8 33.5 18.2Q32.4 17.6 31.9 16.6Q31.3 15.5 31.3 13.9L31.3 9.3L30.3 9.3Q29.6 9.3 29.2 9Q28.9 8.6 28.9 8Q28.9 7.3 29.2 7Q29.6 6.6 30.3 6.6L31.3 6.6L31.3 4.8Q31.3 3.8 31.8 3.4Q32.3 2.9 33.2 2.9Q34.1 2.9 34.5 3.4Q35 3.8 35 4.8L35 6.6L37.3 6.6Q37.9 6.6 38.3 7Q38.7 7.3 38.7 8Q38.7 8.6 38.3 9Q37.9 9.3 37.3 9.3L35 9.3L35 13.7Q35 14.8 35.4 15.3Q35.9 15.8 37 15.8Q37.3 15.8 37.6 15.7Q37.9 15.6 38.2 15.6Q38.6 15.6 38.8 15.8Q39 16 39 16.8Q39 17.4 38.8 17.8Q38.6 18.3 38.1 18.5Q37.8 18.6 37.3 18.7Q36.7 18.8 36.3 18.8Z';
const WORD_MELD_D =
  'M41.8 18.7Q41.2 18.7 40.9 18.3Q40.6 18 40.6 17.5L40.6 2.4Q40.6 1.9 40.9 1.6Q41.2 1.2 41.8 1.2Q42.3 1.2 42.6 1.4Q42.8 1.6 43.1 2.1L49.4 13.9L48.7 13.9L55 2.1Q55.2 1.6 55.5 1.4Q55.8 1.2 56.3 1.2Q56.8 1.2 57.1 1.6Q57.4 1.9 57.4 2.4L57.4 17.5Q57.4 18 57.1 18.3Q56.8 18.7 56.3 18.7Q55.7 18.7 55.4 18.3Q55.1 18 55.1 17.5L55.1 5L55.7 5L50.1 15.4Q49.9 15.7 49.6 15.9Q49.4 16.1 49 16.1Q48.6 16.1 48.4 15.9Q48.2 15.7 48 15.4L42.3 5L42.9 5L42.9 17.5Q42.9 18 42.6 18.3Q42.3 18.7 41.8 18.7ZM66.2 18.7Q64.3 18.7 62.9 18Q61.5 17.2 60.8 15.9Q60 14.5 60 12.6Q60 10.8 60.7 9.4Q61.5 8 62.8 7.2Q64.1 6.5 65.8 6.5Q67 6.5 68 6.9Q69 7.3 69.6 8Q70.3 8.8 70.7 9.9Q71 11 71 12.3Q71 12.7 70.8 12.9Q70.6 13.1 70.1 13.1L61.9 13.1L61.9 11.6L69.4 11.6L69 12Q69 10.8 68.6 9.9Q68.3 9.1 67.6 8.6Q66.9 8.2 65.9 8.2Q64.7 8.2 64 8.7Q63.2 9.2 62.8 10.2Q62.3 11.1 62.3 12.4L62.3 12.5Q62.3 14.7 63.4 15.7Q64.4 16.8 66.3 16.8Q67 16.8 67.8 16.6Q68.6 16.4 69.3 16Q69.8 15.7 70.1 15.7Q70.4 15.8 70.6 16Q70.8 16.2 70.9 16.5Q70.9 16.7 70.8 17Q70.6 17.3 70.3 17.6Q69.4 18.1 68.3 18.4Q67.3 18.7 66.2 18.7ZM77.1 18.7Q75.2 18.7 74.2 17.6Q73.3 16.5 73.3 14.4L73.3 2.5Q73.3 1.9 73.6 1.6Q73.9 1.2 74.5 1.2Q75.1 1.2 75.4 1.6Q75.7 1.9 75.7 2.5L75.7 14.3Q75.7 15.5 76.2 16.1Q76.7 16.7 77.6 16.7Q77.9 16.7 78 16.7Q78.2 16.6 78.4 16.6Q78.7 16.6 78.8 16.8Q78.9 17 78.9 17.5Q78.9 18 78.7 18.3Q78.5 18.6 78 18.7Q77.8 18.7 77.5 18.7Q77.3 18.7 77.1 18.7ZM84.7 18.7Q83.2 18.7 82 18Q80.8 17.2 80.2 15.8Q79.5 14.4 79.5 12.6Q79.5 10.7 80.2 9.3Q80.8 8 82 7.2Q83.2 6.5 84.7 6.5Q86.3 6.5 87.4 7.2Q88.5 8 88.9 9.3L88.7 9.3L88.7 2.5Q88.7 1.9 89 1.6Q89.3 1.2 89.9 1.2Q90.4 1.2 90.8 1.6Q91.1 1.9 91.1 2.5L91.1 17.4Q91.1 18 90.8 18.3Q90.5 18.7 89.9 18.7Q89.3 18.7 89 18.3Q88.7 18 88.7 17.4L88.7 15.3L88.9 15.8Q88.6 17.1 87.4 17.9Q86.3 18.7 84.7 18.7ZM85.4 16.8Q86.4 16.8 87.1 16.3Q87.9 15.8 88.3 14.9Q88.7 14 88.7 12.6Q88.7 10.5 87.8 9.4Q86.9 8.4 85.4 8.4Q84.3 8.4 83.6 8.8Q82.8 9.3 82.4 10.3Q82 11.2 82 12.6Q82 14.6 82.9 15.7Q83.8 16.8 85.4 16.8Z';

export function LogoMark({ size = 24, className = 'brand-mark' }: { size?: number; className?: string }) {
  const uid = useId();
  const gradId = `bm-lg-${uid}`;
  const specId = `bm-sp-${uid}`;
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0.1" y1="0.08" x2="0.92" y2="0.92">
          <stop offset="0%" stopColor="var(--bm-logo-hi, color-mix(in srgb, var(--bm-accent) 62%, white))" />
          <stop offset="52%" stopColor="var(--bm-logo-mid, var(--bm-accent))" />
          <stop offset="100%" stopColor="var(--bm-logo-deep, color-mix(in srgb, var(--bm-accent) 70%, black))" />
        </linearGradient>
        <radialGradient id={specId} cx="0.28" cy="0.26" r="0.45">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill={`url(#${gradId})`} d={MARK_BODY_D} />
      <path fill={`url(#${specId})`} d={MARK_BODY_D} />
      <path fill="#ffffff" fillOpacity="0.96" d={MARK_SPARK_D} />
    </svg>
  );
}

export function Logo({ markSize = 25, wordHeight = 16.5 }: { markSize?: number; wordHeight?: number }) {
  return (
    <span className="brand" role="img" aria-label="BotMeld">
      <LogoMark size={markSize} />
      <svg
        className="brand-wordmark"
        viewBox="0 0 91.7 20"
        height={wordHeight}
        aria-hidden="true"
        style={{ display: 'block', flex: 'none' }}
      >
        <path className="brand-word-bot" fill="currentColor" d={WORD_BOT_D} />
        <path className="brand-word-meld" fill="var(--bm-logo-meld, var(--bm-accent))" d={WORD_MELD_D} />
      </svg>
    </span>
  );
}
type AvatarProps = { member?: Member; missingRole?: 'bot' | 'worker'; pet?: Member['pet']; size?: number; mood?: Mood; activityOrder?: Activity['order']; prop?: Prop };
export function memberMood(member?: Member, order?: Activity['order']): Mood {
  if (member?.needsHuman || order === 0) return 'asking';
  if (member?.archived || member?.taskStatus === 'paused' || member?.taskStatus === 'pausing')
    return 'paused';
  if (member?.taskStatus === 'submitted' || member?.taskStatus === 'accepted') return 'done';
  if (member?.role === 'worker') return (order === undefined ? member.taskStatus === 'running' : order === 1) ? 'working' : 'idle';
  return member?.busy ? 'working' : 'idle';
}
export const Avatar = memo(function Avatar({
  member,
  pet = member?.pet,
  missingRole = 'bot',
  size = 32,
  activityOrder,
  mood = memberMood(member, activityOrder),
  prop = member?.role === 'worker' ? (member.displayTool ?? member.tool ?? 'none') : undefined,
}: AvatarProps) {
  const {kind, color, item, itemColor, itemFollow} = pet ?? {};
  const packs = useSyncExternalStore(onVisualChange, visualSnapshot);
  const src = useMemo(
    () => kind && color ? imageFor({kind, color, item, itemColor, itemFollow}, size, mood, prop) : missingImage(missingRole, size),
    [kind, color, item, itemColor, itemFollow, size, mood, prop, missingRole, packs],
  );
  return (
    <span className={'avatar ' + mood} style={{ width: size, height: size }} aria-hidden="true">
      <img alt="" draggable={false} width={size} height={size} src={src} />
      {pet && mood === 'asking' && size < 72 && <i>!</i>}
    </span>
  );
});
export function Companions() {
  return (
    <div className="companions">
      <Avatar pet={pets[0]} size={54} mood="working" />
      <Avatar pet={pets[2]} size={69} />
      <Avatar pet={pets[3]} prop="lens" size={49} />
    </div>
  );
}
export function Icon({
  label,
  title = label,
  icon: Glyph,
  size = 17,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: LucideIcon; size?: number }) {
  return (
    <button
      type="button"
      className={'icon ' + className}
      aria-label={label}
      aria-description={title !== label ? title : undefined}
      {...rest}
    >
      <Glyph size={size} />
    </button>
  );
}
export function CopyButton({ text, label = tr('复制') }: { text: string; label?: string }) {
  const [copied, set] = useState(false);
  const { say } = useUI();
  return (
    <Icon
      label={copied ? tr('已复制') : label}
      size={14}
      icon={copied ? Check : Copy}
      onClick={() =>
        void copyText(text).then(
          () => {
            set(true);
            setTimeout(() => set(false), 1600);
          },
          () => say(tr('无法访问剪贴板，可选中文字后复制')),
        )
      }
    />
  );
}
export function Badge({ count, unread }: { count?: number; unread?: boolean }) {
  if (!count) return null;
  const label = count + (unread ? tr(' 条未读') : tr(' 项待处理'));
  return (
    <span
      className={'badge' + (unread ? ' blue' : '')}
      aria-label={label}
      data-hint={label}
    >
      {count > 9 ? '9+' : count}
    </span>
  );
}
export function Spin() {
  return <LoaderCircle className="spin" aria-label={tr("加载中")} size={17} />;
}
const formats = (lang: string) => ({
    clock: new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    date: new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric' }),
    calendar: new Intl.DateTimeFormat(lang, { month: 'long', day: 'numeric', weekday: 'short' }),
    withYear: new Intl.DateTimeFormat(lang, { year:'numeric',month: 'long', day: 'numeric', weekday: 'short' }),
  });
  const dates = { en: formats('en'), 'zh-CN': formats('zh-CN') };
  export function day(at: number) {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString()
    ? tr('今天')
    : dates[locale()][d.getFullYear() !== new Date().getFullYear() ? 'withYear':'calendar'].format(d);
}
export function Time({ at, short = false, full = false }: { at?: number; short?: boolean; full?: boolean }) {
  if (!at) return null;
  const d = new Date(at);
  const {clock,date}=dates[locale()];
  const stamp = d.toLocaleString(locale(), { hour12: false });
  return (
    <time dateTime={d.toISOString()} data-hint={stamp}>
      {full
        ? stamp
        : day(at) === tr('今天')
          ? clock.format(d)
          : date.format(d) + (short ? '' : ' ' + clock.format(d))}
    </time>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
export function Loading({ error, retry }: { error?: string; retry?: () => void }) {
  return (
    <Empty>
      {error ? (
        <>
          {error}{' '}
          {retry && (
            <button type="button" className="link" onClick={retry}>
              {tr("重试")}
            </button>
          )}
        </>
      ) : (
        <Spin />
      )}
    </Empty>
  );
}
// On desktop reserve bare chevrons for inline disclosure, even in dense lists.
const desktopIcons = typeof window !== 'undefined' && window.botmeld?.kind === 'windows';
export const NavArrow = desktopIcons ? CornerDownRight : ChevronRight;
// Text-only links keep their original chevron off desktop.
export function TextChevron({size}: {size: number}) {
  return desktopIcons ? null : <ChevronRight size={size} />;
}
export const DialogMark = desktopIcons ? AppWindow : ChevronRight;

export function Row({
  icon: Glyph,
  lead,
  titleText,
  detail,
  tail,
  accent,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  lead?: ReactNode;
  titleText: ReactNode;
  detail?: ReactNode;
  tail?: ReactNode;
  accent?: boolean;
}) {
  const Tail = props['aria-haspopup'] === 'dialog' ? DialogMark : NavArrow;
  return (
    <button type="button" className={'item ' + (accent ? 'highlight ' : '') + className} {...props}>
      {Glyph ? <Glyph size={18} /> : lead}
      <span className="item-copy">
        <span>{titleText}</span>
        {detail && <small>{detail}</small>}
      </span>
      {tail !== undefined ? tail : props['aria-expanded'] !== undefined
        ? <ChevronRight size={14} aria-hidden />
        : <Tail size={14} className="entry-mark" aria-hidden />}
    </button>
  );
}
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export function Footer({
  label = tr('保存'),
  busy = false,
  disabled = false,
  children,
}: {
  label?: string;
  busy?: boolean;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const { back, online } = useUI();
  return (
    <footer className="actions">
      {children}
      <button type="button" className="secondary" onClick={back}>
        {tr("取消")}
      </button>
      <button className="primary" type="submit" disabled={!online || busy || disabled}>
        {busy && <Spin />}
        {label}
      </button>
    </footer>
  );
}
export function DisplayMode() {
  const { darkChoice, setDark } = useUI();
  return (
    <div className="palette-mode" role="group" aria-label={tr('切换明暗')}>
      {([[false, '浅色', Sun], [true, '深色', Moon], [null, '跟随系统', Contrast]] as const).map(
        ([choice, label, Glyph]) => (
          <button key={label} type="button" aria-label={tr(label)} data-hint={tr(label)}
            aria-pressed={darkChoice === choice} onClick={() => setDark(choice)}>
            <Glyph size={15} aria-hidden />
          </button>
        ),
      )}
    </div>
  );
}

export function Swatches({ layout = 'desktop' }: { layout?: 'desktop' | 'mobile' | 'settings' }) {
  const { theme: base, palette: theme = base, setTheme, dark } = useUI();
  const packs = useSyncExternalStore(onVisualChange, visualSnapshot);
  const extra = packs.filter(p => p.type === 'theme');
  const themes = [
    ...builtins.map(([key,text,kind]) => [key,extra.find(p => p.target === key)?.label ?? tr(text),kind] as const),
    ...extra.filter(p => !p.target).map(p => [p.id, p.label, '单色'] as const),
  ];
  const sample = (id: string) => {
    const colors = extra.find(p => (p.target ?? p.id) === id)?.[dark ? 'dark' : 'light'];
    return colors && { '--sample1': colors.soft, '--sample2': colors.accent } as CSSProperties;
  };
  const floating = layout === 'desktop';
  const [expanded, expand] = useState(false);
  const [hovered, hover] = useState<number>();
  const trigger = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const rail = useRef<ReturnType<typeof paletteRail>>(undefined);
  const id = useId();
  const visible = !floating || expanded;
  const current = Math.max(0, themes.findIndex(([key]) => key === theme));
  const [, label, kind = '单色'] = themes[floating && hovered != null ? hovered : current] ?? themes[current]!;
  const name = themes[current]![1];

  useLayoutEffect(() => {
    if (!visible) return;
    const controls = paletteRail(strip.current!, panel.current!);
    rail.current = controls;
    return () => {
      controls.destroy();
      rail.current = undefined;
    };
  }, [visible, packs]);

  useLayoutEffect(() => {
    rail.current?.center(current);
  }, [current, packs]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const outside = (e: Event) => {
      if (!panel.current?.parentElement?.contains(e.target as Node)) expand(false);
    };
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      expand(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', close, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('keydown', close, true);
    };
  }, [expanded]);

  return (
    <div className={'palette-picker ' + layout} data-open={visible}
      onKeyDown={e => {
        if (!visible || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
        e.preventDefault();
        e.stopPropagation();
        rail.current?.advance(e.key === 'ArrowLeft' ? -1 : 1, true);
      }}>
      {floating && (
        <button className="palette-trigger" type="button" ref={trigger} aria-expanded={expanded}
          aria-controls={id} aria-label={tr('色系') + ' · ' + name} aria-description={name}
          onClick={() => { hover(undefined); expand(!expanded); }}>
          <i className={'sample ' + theme} style={sample(theme)} /><ChevronUp size={12} />
        </button>
      )}
      <div className="palette-panel" ref={panel} id={id} role="group" aria-label={tr('配色')} inert={!visible}>
        <div className="palette-caption">
          {floating ? <><strong>{label}</strong><span>{tr(kind)}</span></> :
            <><strong>{layout === 'mobile' ? tr('外观') : tr('配色')}</strong>
              <span aria-live="polite">{name} · {tr(kind)}</span></>}
          {layout === 'mobile' && <DisplayMode />}
        </div>
        <div className="palette-controls">
          <button type="button" className="palette-arrow" aria-label={tr('上一套配色')}
            onClick={() => rail.current?.advance(-1)}><ChevronLeft size={16} /></button>
          <div className="swatches" ref={strip} role="group" aria-label={tr('色系')}>
            {themes.map(([key, text], i) => (
              <button key={key} type="button" aria-label={text} data-hint={text}
                aria-pressed={theme === key}
                onPointerEnter={e => { if (floating && e.pointerType === 'mouse') hover(i); }}
                onPointerLeave={() => hover(undefined)}
                onClick={() => { if (theme === key) rail.current?.center(i); else setTheme(key); }}>
                <i className={'sample ' + key} style={sample(key)} />
              </button>
            ))}
          </div>
          <button type="button" className="palette-arrow" aria-label={tr('下一套配色')}
            onClick={() => rail.current?.advance(1)}><ChevronRight size={16} /></button>
        </div>
      </div>
    </div>
  );
}
