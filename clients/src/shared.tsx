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
function memberMood(member?: Member): Mood {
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
export function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
  const [copied, set] = useState(false);
  const { say } = useUI();
  return (
    <Icon
      label={copied ? '已复制' : label}
      size={14}
      icon={copied ? Check : Copy}
      onClick={() =>
        void copyText(text).then(
          () => {
            set(true);
            setTimeout(() => set(false), 1600);
          },
          () => say('无法访问剪贴板，可选中文字后复制'),
        )
      }
    />
  );
}
export function Badge({ count, unread }: { count?: number; unread?: boolean }) {
  if (!count) return null;
  return (
    <span
      className={'badge' + (unread ? ' blue' : '')}
      aria-label={count + (unread ? ' 条未读' : ' 项待处理')}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
export function Spin() {
  return <LoaderCircle className="spin" aria-label="加载中" size={17} />;
}
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const calendar = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
export function day(at: number) {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString()
    ? '今天'
    : (d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + ' 年 ' : '') + calendar.format(d);
}
export function Time({ at, short = false, full = false }: { at?: number; short?: boolean; full?: boolean }) {
  if (!at) return null;
  const d = new Date(at);
  const stamp = d.toLocaleString('zh-CN', { hour12: false });
  return (
    <time dateTime={d.toISOString()} title={stamp}>
      {full
        ? stamp
        : day(at) === '今天'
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
              重试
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
  label = '保存',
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
        取消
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
    <div className="swatches" role="group" aria-label="色系">
      {(
        [
          ['mist', '雾蓝'],
          ['warm', '暖陶'],
          ['astral', '星砚雅青'],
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
