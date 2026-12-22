import { tr, locale } from './locale.ts';
import { copyText } from './platform.ts';
import { memo, useMemo, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import {
  BookOpen,
  BriefcaseBusiness,
  Check,
  ChevronRight,
  CodeXml,
  Copy,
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
import { imageFor, pets, type Mood } from './portraits.ts';
import { useUI } from './context.ts';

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
export function Logo() {
  return (
    <span className="brand">
      <img width={28} height={28} src="./mark.svg" alt="" />
      BotMeld
    </span>
  );
}
type AvatarProps = { member?: Member; pet?: Member['pet']; size?: number; mood?: Mood; prop?: Prop };
export function memberMood(member?: Member): Mood {
  if (member?.needsHuman) return 'asking';
  if (member?.archived || member?.taskStatus === 'paused' || member?.taskStatus === 'pausing')
    return 'paused';
  if (member?.taskStatus === 'submitted' || member?.taskStatus === 'accepted') return 'done';
  return member?.busy ? 'working' : 'idle';
}
export const Avatar = memo(function Avatar({
  member,
  pet = member?.pet ?? pets[0],
  size = 32,
  mood = memberMood(member),
  prop = member?.role === 'worker' ? (member.displayTool ?? member.tool ?? 'none') : undefined,
}: AvatarProps) {
  const { kind, color, item } = pet;
  const src = useMemo(
    () => imageFor({ kind, color, item }, size, mood, prop),
    [kind, color, item, size, mood, prop],
  );
  return (
    <span className={'avatar ' + mood} style={{ width: size, height: size }} aria-hidden="true">
      <img alt="" draggable={false} width={size} height={size} src={src} />
      {mood === 'asking' && size < 72 && <i>!</i>}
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
  icon: Glyph,
  size = 17,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: LucideIcon; size?: number }) {
  return (
    <button type="button" className={'icon ' + className} aria-label={label} title={label} {...rest}>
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
      title={label}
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
    <time dateTime={d.toISOString()} title={stamp}>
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
  return (
    <button type="button" className={'item ' + (accent ? 'highlight ' : '') + className} {...props}>
      {Glyph ? <Glyph size={18} /> : lead}
      <span className="item-copy">
        <span>{titleText}</span>
        {detail && <small>{detail}</small>}
      </span>
      {tail === undefined ? <ChevronRight size={14} /> : tail}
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
export function Swatches() {
  const { theme, setTheme } = useUI();
  return (
    <div className="swatches" role="group" aria-label={tr("色系")}>
      {(
        [
          ['mist', tr('雾蓝')],
          ['warm', tr('暖陶')],
          ['astral', tr('星砚雅青')],
        ] as const
      ).map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={theme === key}
          className={key}
          onClick={() => setTheme(key)}
        />
      ))}
    </div>
  );
}
