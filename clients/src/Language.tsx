import { Languages } from 'lucide-react';
import { locale, setLocale, tr } from './locale.ts';

export function Language({ compact = false }: { compact?: boolean }) {
  return (
    <label className={compact ? 'language compact' : 'setting language'}>
      <Languages size={16} aria-hidden />
      {!compact && <span className="fill">{tr('界面语言')}</span>}
      <select
        aria-label="Language / 界面语言"
        value={locale()}
        onChange={(e) => {
          const language = e.target.value === 'en' ? 'en' : 'zh-CN';
          localStorage.setItem('language', language);
          setLocale(language);
        }}
      >
        <option lang="zh-CN" value="zh-CN">
          简体中文
        </option>
        <option lang="en" value="en">
          English
        </option>
      </select>
    </label>
  );
}
