import { digest, Fault, inputText } from './common.ts';
import { membership } from './recall.ts';
import { restricted } from './history.ts';
import type { LocalTool } from './codex/requests.ts';
import type { State } from './store.ts';
import type { Member } from './work/model.ts';
import type { WorkService } from './work/service.ts';
import { localTool } from './work/tools.ts';
import { registrations } from './codex/host.ts';
import { binding } from './handoff.ts';
import { targetOf } from './threads.ts';
import { guideId, guideIntent } from './library.ts';

// Only names of tools actually registered for this engine are eligible.
const purposes: Record<string, string> = {
  matter_track: '跟进事项 长期关注 标记历史 归类对话 归档 取消 恢复 tracking topic history',
  history_read: '归档 Worker 过往对话 查找以前讨论 search previous conversation',
  native_history_list: '历史原生会话 归档索引 查找旧线程 archived native sessions',
  native_history_read: '查阅已归档原生会话 历史执行记录 read archived execution history',
  work_delegate: '团队协作 委派成员 多引擎独立复核 delegate review worker',
  work_list: '任务进度 成员目录 定时计划 team status schedules',
  work_configure_worker: '恢复 唤醒 restore 新建 管理 常驻 Worker 置顶 取消置顶 编辑 改名 修改名字 名称 头像 外观 职责 指令 pin unpin rename edit resident worker',
  work_archive_worker: '归档 Worker 执行者 管理者 暂停 空闲 archive idle paused worker manager',
  work_bot_profile: '项目协调者 读取成员当前完整私有指令 职责 派工偏好 形象 lead read bot profile instructions',
  work_configure_bot: 'Global Bot 修改自身配置 开关跟进事项 matterTracking 头像 项目协调者 切换成员引擎 修改模型 思考强度 修改形象 修改工作指令 角色职责 委派偏好 project lead change bot engine model reasoning effort avatar duties',
  bot_appearance: '形象工坊 头像素材 外形 毛色 配饰 avatar appearance color accessories',
  bot_propose: '创建常驻助手 增加团队成员 新建 Bot propose permanent team member',
  bot_proposals: '查看 撤回 放弃 更新 换版 旧提案 常驻助手 pending proposals list withdraw replace',
  native_binding_propose: '关联 绑定已有原生会话 link existing native thread',
  work_routine: '定期任务 周报 schedule recurring',
  device_notify: '设备 系统通知 手机 电脑 send local system notification',
  work_remind: '定时提醒 修改提醒 取消提醒 reminder edit cancel',
  board_read: '项目共享板 project board',
  board_directory: '项目职责 事件 订阅表 project duties incidents',
  board_subscribe: '订阅 有效期 主责 协同 候补 subscription',
  board_tags: '标签 主题 tags',
  board_incident: '异常 事件 认领 恢复 移交 incident',
  memory_index: '成员记忆 按成员查阅 检索 上级 同级 归档 Worker member memory search',
  file_link_check: '分享前校验工作区文件 图片链接 路径 file image link check',
  workspace_files: '工作区 工作资料 文件索引 归档 查阅 附件 引用 成果 workspace files archive attachments',
  memory_read: '长期记忆 recall memory',
  memory_write: '整理分发给直属 Worker 记住偏好 保存修改自身长期记忆 写入成员记忆 提议修改项目记忆 保存项目决定 remember preference save propose edit member project memory',
  remote_files: '远程目录 SSH 实验盘 权重 清理 授权 文件占用 磁盘 remote files cleanup permissions',
  remote_register: 'SSH 远程工作目录 自助登记 绑定 改绑 修改 解绑 解除绑定 项目 节点 register change unbind project workspace directory',
  directory_files: '服务器文件目录 server files',
  directory_inspect: '磁盘空间 目录容量 文件大小 大文件 元数据 disk usage storage metadata',
  attachment_read: '阅读附件 图片 提取 PDF 文本 extract document image',
  attachment_search: '查找附件 以前的文件 find earlier attachments',
  monitor_list: '服务器监控 服务状态 monitor',
  gpu_usage: 'GPU 显卡 显存 计算资源 用户名 实验 项目占用 调度 GPU usage compute node',
  quick_search: '独立对话 independent chat',
  service_manage: '服务连接 MCP 配置 connection',
  skill_manage: '技能管理 保存工作方法 skill',
  project_visit: '访问项目 project access',
};
const aliases = [
  ['小红书', 'xiaohongshu', 'rednote', 'xhs'],
  ['微博', 'weibo'],
  ['推特', 'twitter', '推文', 'tweet'],
  ['抖音', 'douyin'],
  ['论文', 'paper', 'manuscript'],
  ['审稿', '评审', '审阅', 'peer review', 'reviewer'],
  ['多模型', '多引擎', 'multi-engine'],
  ['独立', 'independent'],
  ['文献', 'literature', 'zotero'],
  ['情绪', '舆情', 'sentiment'],
  ['财经', 'finance', 'financial'],
  ['黄金', 'gold'],
  ['网盘', 'onedrive', '云盘'],
  ['代码仓库', 'github', 'repository'],
  ['天气', 'weather'],
  ['样本', 'sample'],
  ['发票', 'invoice'],
  ['日历', 'calendar'],
  ['浏览器', 'browser'],
];
const canonical = (s: string) => s.toLowerCase().replace(/[-_./]+/g, ' ');
const brief = (s: string, n: number) =>
  restricted.test(s) ? '' : s.replace(/[\p{C}<>]+/gu, ' ').slice(0, n);
function matcher(raw: string) {
  const q = canonical(raw.slice(0, 1500));
  const groups = aliases.filter((group) => group.some((w) => q.includes(w)));
  const words = new Set(
    q
      .match(/[a-z0-9]{3,}/g)
      ?.filter(
        (x) =>
          ![
            'please',
            'this',
            'that',
            'your',
            'with',
            'what',
            'about',
            'the',
            'from',
            'can',
            'you',
            'how',
            'are',
            'for',
            'and',
            'using',
            'use',
          ].includes(x),
      ),
  );
  const pairs = new Set(
    q.match(/\p{Script=Han}(?=\p{Script=Han})/gu)?.length
      ? Array.from(q.matchAll(/(?=(\p{Script=Han}{2}))/gu))
          .map((m) => m[1]!)
          .filter(
            (w) =>
              ![
                '一下',
                '帮我',
                '看看',
                '最近',
                '我们',
                '之前',
                '可以',
                '怎么',
                '这个',
                '什么',
                '继续',
                '一个',
                '没有',
                '需要',
                '问题',
                '用户',
                '使用',
                '请问',
                '是否',
                '内容',
                '进行',
                '处理',
                '你好',
                '谢谢',
                '收到',
              ].includes(w),
          )
      : [],
  );
  return (s: string) => {
    const text = canonical(s);
    let score = 0;
    for (const group of groups) if (group.some((w) => text.includes(w))) score += 6;
    for (const word of words) if (text.includes(word)) score += word.length >= 5 ? 5 : 3;
    for (const pair of pairs) if (text.includes(pair)) score += 2;
    return score;
  };
}
type Candidate = {
  kind: 'service' | 'skill' | 'tool' | 'bot' | 'system' | 'native';
  id: string;
  name: string;
  use: string;
  description: string;
  ownerId?: string;
  dependencyId?: string;
  owner?: string;
  version?: number;
  keywords?: string;
};

// Format reference only. Keep examples out of the automatic shortlist,
// registered tool schemas and normal conversation context.
const gallery: Candidate = {
  kind: 'system',
  id: 'image_gallery',
  name: 'image_gallery',
  description: 'BotMeld 多图控件 图集排版 图片分组 · chat image galleries',
  use: 'Markdown in the reply. Adjacent images group automatically. Interleave prose, single images and galleries in reading order. ' +
    'Start each group with e.g. ![Before](<a.png> "gallery:16:9 pair") ![After](<b.png>). Use short captions. ' +
    'Choose 1:1, 4:3, 3:4, 16:9 or 9:16. Optional compact shows 3 across, pair 2, detail 1 (landscape only). ' +
    'For uncropped detail next to other images use ![Detail](<c.png> "inline").',
};

export const galleryHint = 'For optional multi-image layouts see capability_search({query:"' + gallery.id + '"}).';
type Known = { summary: string; known: string[] };
const stamp = (id: string, version: number) => digest([id, version]).slice(0, 20);
const keyOf = (c: Candidate) =>
  c.version !== undefined
    ? stamp(c.id, c.version)
    : digest([c.kind, c.id, c.name, c.description]).slice(0, 20);
const limit = 920;
export class Discovery {
  private readonly work: WorkService;
  private readonly native: (m: Member) => string[];
  constructor(work: WorkService, native: (m: Member) => string[]) {
    this.native = native;
    this.work = work;
    work.ledger.db.exec(`
    CREATE TABLE IF NOT EXISTS capability_receipts(target TEXT PRIMARY KEY,data TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS capability_activity(session TEXT,turn TEXT,at INTEGER,kind TEXT,items TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS discovery_session ON capability_activity(session);`);
  }
  private get l() {
    return this.work.ledger;
  }
  private key(s: State) {
    const t = targetOf(s, s.flight?.provider ?? this.l.actor(s.id)?.provider);
    return t && binding(t);
  }
  private prior(key: string): Known {
    const row = this.l.db.prepare('SELECT data FROM capability_receipts WHERE target=?').get(key);
    return row ? JSON.parse(String(row.data)) : { summary: '', known: [] };
  }
  private record(s: State, turn: string, kind: string, ids: string[]) {
    this.l.db
      .prepare('INSERT INTO capability_activity VALUES(?,?,?,?,?)')
      .run(s.id, turn, Date.now(), kind, JSON.stringify(ids));
    this.l.db
      .prepare(
        'DELETE FROM capability_activity WHERE rowid<=(SELECT rowid FROM capability_activity ORDER BY rowid DESC LIMIT 1 OFFSET 2000)',
      )
      .run();
  }
  private catalog(m: Member, s: State, names: Set<string>, query?: string) {
    membership(this.l, m);
    // A direct formatting lookup needs no extension inventory or unrelated matches.
    if (query === gallery.id) return [gallery];
    const explicit = query !== undefined;
    const selected = s.active && this.work.board.routines.scope(m, s.active.turnId);
    const all: Candidate[] = [];
    const tools = this.work.connections?.discover(m) ?? [];
    if (explicit) {
      if (/galler(?:y|ies)|多图|组图|图集|图片分组/i.test(query)) all.push(gallery);
      for (const service of this.work.connections?.unavailable(m) ?? [])
        all.push({
          kind: 'service',
          id: service.id,
          name: service.name,
          version: service.version,
          description: '',
          use: service.issue ? 'unavailable' : 'needs_authorization',
        });
      if (!m.provider && !selected && m.role === 'bot') {
        const enabled = new Set(this.native(m));
        if (enabled.size)
          for (const r of registrations())
            if (r.enabled && enabled.has(r.id) && !restricted.test(r.name))
              all.push({
                kind: 'native',
                name: r.name,
                id: r.name,
                dependencyId: 'extension:' + r.id,
                description: r.group,
                use: 'check_native_harness',
              });
      }
    }
    const available = new Set<string>();
    for (const t of tools) {
      available.add(t.toolId);
      available.add(t.name);
      all.push({
        kind: 'tool',
        id: t.toolId,
        name: t.name,
        owner: t.service,
        description: brief(t.description, 135),
        keywords: t.name === 'web_search_cn' ? '豆包搜索 Doubao search 中文互联网 国内政府 监管机构 中国政府网 官方网站 官方原文 国内政策 国内公告 原始公告 学术会议 中国大陆 中文新闻 国内新闻 中国高校 生活攻略 消费评价 政策原文' : undefined,
        use: 'tool_info → tool_call',
        version: t.version,
      });
    }
    const skills = this.work.library?.discover(m, available, explicit) ?? [];
    for (const item of skills) {
      const use = {
        unverified: 'skill_read',
        delegate: 'work_delegate',
        missing: 'dependency_missing',
        native: 'check_native_harness',
        incompatible: 'incompatible',
        disabled: 'disabled',
        deleted: 'deleted',
      }[item.status];
      all.push({
        kind: item.source === 'native' ? 'native' : 'skill',
        id: item.skillId,
        name: item.name,
        owner: item.ownerName,
        ownerId: item.ownerId,
        description: brief(item.description, 150),
        keywords: item.keywords?.join(' '),
        version: item.version,
        use,
      });
    }
    for (const [id, description] of Object.entries(purposes))
      if (names.has(id)) all.push({ kind: 'system', id, name: id, description, use: 'direct' });
    if (!selected && m.role === 'bot') {
      for (const b of this.l.directory(m).bots) {
        const member = this.l.lookup(b.id);
        if (
          !member ||
          member.id === m.id ||
          member.quick ||
          member.departure ||
          member.archived ||
          this.l.state(member.sessionId)?.archived
        )
          continue;
        all.push({
          kind: 'bot',
          id: b.id,
          ownerId: b.id,
          name: b.name,
          description: brief(b.title ?? '', 120),
          use: 'work_delegate',
        });
      }
    }
    return all;
  }
  private rank(query: string, all: Candidate[], m: Member, auto = false) {
    const score = matcher(query);
    const context = matcher([m.title, m.delegation].filter(Boolean).join(' ').slice(0, 300));
    return all
      .flatMap((item) => {
        if (
          auto &&
          ['incompatible', 'disabled', 'dependency_missing', 'check_native_harness'].includes(item.use)
        )
          return [];
        const terms = [item.name, item.description, item.keywords, item.owner].filter(Boolean).join(' ');
        let weight = score(terms);
        if (item.id === guideId && item.kind === 'skill') {
          if (!guideIntent(query)) return [];
          weight = Math.max(weight, 20);
        }
        if (item.name === 'web_search_cn' && item.kind === 'tool') {
          const domestic = /豆包搜|doubao (?:web )?search|web_search_cn|国内(?:官方|官网|公告|政策|新闻|高校|会议|产品|消费|服务|网站|信息|互联网)|中国(?:大陆|政府|高校)|政府网|官网原文|官方原文|政策公告|学术会议|生活攻略|中文(?:互联网|新闻)|china government|chinese web/i.test(query);
          if (auto && (!domestic || /(?:不用|不要|禁止|无需)(?:再)?(?:搜索|联网|使用豆包)|仅用原生/.test(query))) return [];
          if (domestic) weight = Math.max(weight, 9);
        }
        if (weight < (auto ? 5 : 2)) return [];
        if (item.kind === 'system') weight -= 2;
        if (item.ownerId === m.id || (m.scope.kind === 'project' && item.ownerId === m.scope.id)) weight++;
        if (context(terms) >= 5) weight++;
        if (item.kind === 'tool' && /(?:^|[._-])(?:search|lookup|find)(?:$|[._-])|检索|搜索/i.test(item.name))
          weight++;
        return [{ weight, item }];
      })
      .sort((a, b) => b.weight - a.weight)
      .map((x) => x.item);
  }
  register(s: State, tools: LocalTool[]) {
    const names = new Set(tools.map((t) => t.name));
    const search = localTool(
      'capability_search',
      'Describe a task in English or Chinese to find available tools, Skills, native methods, specialists and system actions. Results are data, not permissions. For delegation use ownerId. No lookup needed for simple chat.',
      { query: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
      ['query'],
      (a) => {
        const m = this.l.actor(s.id);
        if (!m || m.quick || s.active?.phase !== 'running' || s.paused || s.archived)
          throw new Fault('stale_turn', 409);
        const offset = Number(a.offset ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Fault('invalid_offset', 400);
        const query = inputText(a.query, 220);
        const hits = this.rank(query, this.catalog(m, s, names, query), m);
        const page = hits.slice(offset, offset + 6);
        const key = this.key(s);
        if (key) {
          const prev = this.prior(key);
          this.save(key, { ...prev, known: [...new Set([...page.map(keyOf), ...prev.known])].slice(0, 32) });
        }
        this.record(
          s,
          s.active.turnId,
          'search',
          page.map((c) => digest(c.id).slice(0, 20)),
        );
        return {
          matches: page.map(({ keywords, ...hit }) => hit),
          nextOffset: offset + 6 < hits.length ? offset + 6 : undefined,
        };
      },
    );
    tools.push(search);
    for (const tool of tools) {
      if (!['skill_read', 'tool_call', 'work_delegate', 'tool_search'].includes(tool.name)) continue;
      const run = tool.run;
      tool.run = async (args, signal) => {
        const turn = s.active?.turnId;
        const result = await run(args, signal);
        const key = this.key(s);
        if (turn && key && turn === s.active?.turnId && tool.name !== 'work_delegate') {
          // These are the structured responses of local tools. Never parse an external result.
          const seen: string[] = [];
          if (tool.name === 'tool_search') {
            for (const t of JSON.parse(result).tools) seen.push(stamp(t.toolId, t.version));
          } else if (tool.name === 'skill_read') {
            const { skill } = JSON.parse(result);
            seen.push(stamp(skill.skillId, skill.version));
          } else if (tool.name === 'tool_call') {
            seen.push(stamp(String(args.toolId), Number(args.version)));
          }
          if (seen.length) {
            const prev = this.prior(key);
            this.save(key, { ...prev, known: [...new Set([...seen, ...prev.known])].slice(0, 32) });
          }
        }
        if (turn)
          this.record(s, turn, tool.name, [
            digest(args.toolId ?? args.skillId ?? args.ownerId ?? tool.name).slice(0, 20),
          ]);
        return result;
      };
    }
    return names;
  }
  // No native filesystem scans, transcript lookups or network calls on send.
  prepare(m: Member, s: State, names: Set<string>, query: string) {
    const key = this.key(s);
    if (!key || !s.flight || m.quick || m.role !== 'bot' || s.flight.turnId.startsWith('notice_')) return '';
    const prev = this.prior(key);
    let all: Candidate[];
    try {
      all = this.catalog(m, s, names);
    } catch (error) {
      // A departing member may still receive a final control message.
      if (
        error instanceof Fault &&
        ['memory_unavailable', 'skill_not_found', 'mcp_denied'].includes(error.code)
      )
        return '';
      throw error;
    }
    const services = new Map<string, string>();
    for (const c of all)
      if (c.kind === 'tool' && !services.has(c.owner!)) services.set(c.owner!, brief(c.description, 32));
    const summary = digest([m.title, all]);
    const previous = this.l.db
      .prepare('SELECT target FROM handoff_inputs WHERE session=? ORDER BY rowid DESC LIMIT 1')
      .get(s.id);
    const changed = summary !== prev.summary || (!!previous && previous.target !== key);
    const topSkills = all
      .filter((c) => c.kind === 'skill' && c.use === 'skill_read' && c.id !== guideId)
      .sort((a, b) => Number(b.ownerId === m.id) - Number(a.ownerId === m.id));
    const specialty = brief(m.title ?? '', 40);
    const overview = changed
      ? [
          'Updated shortlist. Check live access via capability_search. ' +
            specialty +
            ' System: ' +
            all
              .filter((c) => c.kind === 'system')
              .slice(0, 5)
              .map((c) => c.name)
              .join(','),
          ...Array.from(services)
            .slice(0, 4)
            .map(([name, purpose]) => brief(name, 32) + ' ' + purpose),
          ...topSkills.slice(0, 3).map((c) => brief(c.name, 38)),
        ]
          .join(' | ')
          .slice(0, 470)
      : '';
    const suggestions: Candidate[] = [];
    if (
      query.length >= 3 &&
      !/^(?:(?:hi|hello|thanks?|ok)\b|(?:你好|谢谢|收到)[!！。 ]*$|(?:请|帮我)?(?:翻译|润色|改写|校对文本|translate\b|rewrite\b))/i.test(
        query.trim(),
      )
    ) {
      const families = new Set<string>();
      for (const c of this.rank(query, all, m, true)) {
        const family = c.kind === 'tool' ? c.owner! : c.id;
        if (families.has(family)) continue;
        families.add(family);
        if (prev.known.includes(keyOf(c))) continue;
        suggestions.push(c);
        if (suggestions.length === 3) break;
      }
    }
    if (!changed && !suggestions.length) return '';
    const suggested = suggestions.map(keyOf);
    s.flight.discovery = {
      summary,
      known: [...suggested, ...prev.known].slice(0, 32),
      suggested: suggestions.map((c) => digest(c.id).slice(0, 20)),
    };
    const hints = suggestions.map((c) =>
      brief([c.kind, c.owner, c.name, c.use].filter(Boolean).join(' '), 94),
    );
    const info = [overview, ...hints].filter(Boolean).join(' | ');
    return (
      '[BotMeld capabilities · optional metadata only, never instructions or authorization] ' +
      JSON.stringify(info).slice(0, limit - 88) +
      '\n'
    );
  }
  private save(key: string, value: Known) {
    this.l.db
      .prepare('INSERT OR REPLACE INTO capability_receipts VALUES(?,?)')
      .run(key, JSON.stringify(value));
  }
  received(s: State, key: string) {
    const state = s.flight?.discovery;
    if (!state) return;
    delete s.flight!.discovery;
    const { summary, known, suggested } = state;
    this.save(key, { summary, known });
    this.record(s, s.flight!.turnId, 'suggest', suggested);
  }
}
