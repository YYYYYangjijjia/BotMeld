import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fault, inputText } from './common.ts';
import { restricted } from './history.ts';
import { readSmall } from './repositories/paths.ts';

export const guideId = 'bm-extension-guide';
export const methodFile = 'builtin-methods.json';
const folder = fileURLToPath(new URL('./skills/', import.meta.url));

export function method(content: string) {
  const text = inputText(content, 32000);
  const match =
    /^---\nname: (bm-[a-z0-9]+(?:-[a-z0-9]+)*)\ndescription: ([^\r\n]{1,320})\nversion: ([1-9]\d{0,8})\n---\n([\s\S]+)$/.exec(
      text,
    );
  if (!match || match[1]!.length > 64 || !match[4]!.trim() || restricted.test(text))
    throw new Fault('invalid_builtin_method', 400);
  return { skillId: match[1]!, description: match[2]!, version: Number(match[3]), content };
}

const shipped = readdirSync(folder, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name.startsWith('bm-'))
  .map((d) => {
    const item = method(readFileSync(join(folder, d.name, 'SKILL.md'), 'utf8'));
    if (item.skillId !== d.name) throw new Fault('invalid_builtin_method');
    return item;
  });
export function distribution(extra: unknown) {
  if (!Array.isArray(extra) || extra.length > 64 || Buffer.byteLength(JSON.stringify(extra)) > 1024 * 1024)
    throw new Fault('invalid_method_pack', 400);
  const items = new Map(shipped.map((item) => [item.skillId, item]));
  const changed = new Set<string>();
  for (const text of extra) {
    const entry = method(text);
    const prior = items.get(entry.skillId);
    if (changed.has(entry.skillId) || (prior && prior.version === entry.version && prior.content !== text))
      throw new Fault('method_version_conflict', 409);
    changed.add(entry.skillId);
    if (!prior || prior.version < entry.version) items.set(entry.skillId, entry);
  }
  return items;
}
export function readDistribution(path: string): string[] {
  const bytes = readSmall(path, 1024 * 1024);
  const value = bytes ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) : [];
  distribution(value);
  return value;
}

// Validate the whole replacement off the message path. Retain the last good snapshot.
export function watchDistribution(path: string, publish: (items: ReturnType<typeof distribution>) => void) {
  // An asynchronous first stat can miss a pack written immediately after startup.
  let stamp: string | undefined;
  const reload = () => {
    try {
      const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      const current = st ? [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':') : 'missing';
      if (stamp === current) return;
      publish(distribution(readDistribution(path)));
      stamp = current;
    } catch {
      if (stamp === 'invalid') return;
      stamp = 'invalid';
      console.warn('Invalid method pack. Keeping the last valid library.');
    }
  };
  reload();
  const timer = setInterval(reload, 2000).unref();
  return () => clearInterval(timer);
}

// These are ranking signals only. They neither gate access nor invoke an action.
const examples: Record<string, RegExp> = {
  'bm-use': /怎么用|能帮.{0,6}(什么|啥|干嘛)|哪里看|怎么找|从哪开始|入门|getting started|what can you do/i,
  'bm-skill-creator': /(?:复用|做成|保存|创建|编写|安装|调试|更新|导入).{0,20}(?:流程|方法|技能|skill)|(?:流程|方法).{0,20}(?:复用|做成|保存)|reusable workflow|(?:create|install|edit|test) (?:a )?skill/i,
  'bm-team': /组队|分工|安排.{0,12}(做|负责)|派.{0,8}(做|完成)|团队|招人|组建|常驻|team|delegat|staffing/i,
  'bm-knowledge':
    /记住|别忘|喜欢|偏好|习惯|长期|记忆|撤回.{0,6}(约定|规则)|以后.{0,28}(按|遵守|要求|都要|别再|优先)|knowledg|preference|remember|from now on|always use/i,
  'bm-follow':
    /提醒|定时|追踪|跟进|盯着|订阅|每次.{0,24}(发布|结果|复核|交)|等.{0,15}(出来|发|完成|回复)|when(ever)?.{0,36}(finish|post|result|publish)|remind|follow up|subscribe/i,
  'bm-portrait': /形象|头像|换装|眼镜|毛色|配饰|小熊|角色包|avatar|mascot|accessor|glasses/i,
  'bm-theme': /主题|配色|粉黑|低饱和|高亮|深色|浅色|theme|highlight|colou?r scheme/i,
  'bm-monitor-designer': /监控卡|显卡|GPU|卡数|七日消费|余额|各项目|统计卡|dashboard|monitor card/i,
  'bm-services':
    /监控|健康状态|连不上|服务连接|不报状态|服务.{0,8}(断|检查|保护|配置)|monitor|health check|connection/i,
  [guideId]:
    /开发工具|接入.{0,8}服务|(?:流程|做法|方法|步骤).{0,22}(?:复用|保存|下次|以后)|(?:保存|做成|复用).{0,14}(?:方法|流程|做法)|reusable (workflow|method)|(?:开发|编写|创建|接入|注册|新增|自制|实现|设计|命名|写个|写一个).{0,14}(?:工具|技能|插件|扩展包|skill|mcp|tools?)|(?:工具|技能|插件|扩展包|skill|mcp|tools?).{0,10}(?:开发|接入|命名|更新|规范|导入|导出)|(?:build|develop|author|create|register|write|name|naming)\b.{0,24}\b(?:tools?|skills?|plugins?|mcp)\b/i,
};
export function relevant(id: string, query: string) {
  return query.includes(id) || !!examples[id]?.test(query.slice(0, 1500));
}
