import { providerName, type Member, type Session, type Timeline } from './api.ts';
import { knownReason } from './errors.ts';
import { tr, translated } from './locale.ts';

export const tools: Record<string, string> = translated({
  imageGeneration: '生成图片',
  contextCompaction: '压缩上下文',
  bot_propose: '提议创建常驻助手',
  bot_appearance: '查看形象素材',
  memory_write: '项目记忆',
  bot_proposals: '管理常驻助手提案',
  work_bot_profile: '查看项目成员配置',
  work_configure_bot: '修改项目成员配置',
  native_binding_propose: '提议绑定原生会话',
  profile_update:'更新工作约定',
  profile_read:'查看工作约定',
  work_capabilities:'查看可用引擎',
  quick_search: '检索独立对话',
  quick_read: '核对来源原文',
  quick_handoff: '转交给助手',
  work_current: '核对当前任务',
  work_evidence: '核对工作依据',
  work_progress: '更新进度',
  work_submit: '提交报告',
  work_silent: '静默处理',
  work_remind: '安排提醒',
  work_list: '查看工作列表',
  work_read: '查看任务与报告',
  directory_request: '申请目录权限',
  directory_files: '访问服务器目录',
  remote_files: '访问远程项目目录',
  remote_register: '管理远程工作目录',
  work_delegate: '委派任务',
  work_assign: '分配执行者',
  work_control: '调整任务',
  work_configure_worker: '配置 Worker',
  work_archive_worker: '归档 Worker',
  board_read: '查看共享板',
  board_subscribe: '更新订阅',
  board_ack: '确认已读',
  board_post: '发布共享板消息',
  botmeld_ask: '向你提问',
  botmeld_consult: '征询委派方',
});

export function toolLabel(name: string) {
  const key = Object.hasOwn(tools, name) ? name : name.replace(/^(?:mcp__botmeld__|botmeld_)/, '');
  return Object.hasOwn(tools, key) ? tools[key] : name;
}

export function reviewToolStatus(tool: Pick<Timeline['tools'][number], 'type'|'status'|'exitCode'>) {
  if (tool.type === 'tool.started') return tr('执行结果未确认');
  if (tool.status === 'cancelled' || tool.status === 'canceled') return tr('已取消');
  if (tool.status === 'failed' || tool.status === 'error' || (tool.exitCode != null && tool.exitCode !== 0))
    return tr('操作失败');
  return tool.status === 'completed' ? tr('已完成') : tr('已结束');
}

type Frame = Pick<Session, 'recovery' | 'review' | 'paused'>;
type Diagnostic = NonNullable<NonNullable<Session['review']>['diagnostic']>;

// A started item can outlive its turn when the engine never sent item/completed.
export function runningLabel(s: Session | undefined, turnId: string, online: boolean) {
  if (s?.review?.turnId === turnId && s.review.outcome === 'failed') return '本轮失败';
  if (online && s?.active?.turnId === turnId) {
    if (s.recovery?.status === 'checking') return '正在核对';
    return '正在执行';
  }
  return '结果未确认';
}

// Use only visible evidence from this turn. Later queued messages, edited
// replacements and hidden dispatches must never become the review prompt.
export function reviewEvidence(sessionId: string, review: NonNullable<Session['review']>, timeline?: Timeline) {
  const { turnId, messageId } = review;
  const messages = turnId && timeline ? timeline.messages.filter(m => m.sessionId === sessionId &&
    m.turnId === turnId && m.source === 'user' && !m.withdrawn && !m.hidden) : [];
  const input = messageId ? messages.find(m => m.id === messageId) :
    messages.find(m => m.id === turnId) ?? messages[0];
  const tools = turnId && timeline ? timeline.tools.filter(t => t.turnId === turnId) : [];
  const excerpt = input?.text.trim().replace(/\s+/g, ' ');
  const pending = tools.filter(t => t.type === 'tool.started').length;
  const summary = !tools.length ? tr('当前记录中没有这轮的工具回执。')
    : pending === tools.length && tools.every(t => t.tool === 'contextCompaction')
      ? tr('只看到压缩上下文的开始记录，未收到完成回执。')
      : tr('工具操作 {0} 项，收到结束回执 {1} 项，未确认 {2} 项。', tools.length, tools.length - pending, pending);
  return {
    input, tools, tool: tools[0], at: input?.at ?? tools[0]?.at ?? review.at,
    excerpt: excerpt && (excerpt.length > 48 ? excerpt.slice(0, 48) + '…' : excerpt),
    summary,
  };
}
type Notice = {
  short: string;
  message: string;
  attention?: boolean;
  action?: 'retry' | 'recheck' | 'resume';
  review?: boolean;
};

export function sharedInfo(
  s?: Pick<Session, 'shared'> & { sharedLimited?: boolean; sharedReadOnly?: boolean },
) {
  if (!s?.shared) return;
  return {
    readOnly: s.sharedReadOnly,
    limited: s.sharedLimited,
    text: [
      tr('此会话使用 Codex 原生端当前加载的工具。'),
      s.sharedReadOnly && tr('文件只读。'),
      s.sharedLimited && tr('部分 BotMeld 工具需等原会话重新加载后才能使用。'),
    ]
      .filter(Boolean)
      .join(' '),
  };
}

const stages = translated({
  launch: '启动引擎',
  initialize: '连接引擎',
  login: '检查登录',
  open: '打开会话',
  resume: '恢复会话',
  tools: '加载协作工具',
  dispatch: '投递消息',
  running: '执行任务',
  reconcile: '核对投递结果',
});

// Only display local descriptions and numeric diagnostics. Never interpolate
// provider method names, errors, native IDs or a raw engine payload.
export function recoveryDetails(problem: Diagnostic) {
  return {
    stage: Object.hasOwn(stages, problem.stage) ? stages[problem.stage] : undefined,
    reason: knownReason(problem.reason),
    retries: Number.isSafeInteger(problem.retries) && problem.retries >= 0 ? problem.retries : undefined,
    rpcCode: Number.isSafeInteger(problem.rpcCode) ? problem.rpcCode : undefined,
  };
}

function failedMessage(problem: Diagnostic, engine: string) {
  switch (problem.category) {
    case 'busy':
      return tr('其他客户端仍在使用此会话，空闲后可重试。');
    case 'login':
      if (problem.reason === 'verification_required') return tr('Claude 账号需要验证，暂时无法回复。');
      if (problem.reason === 'profile_changed')
        return tr('{0} 的账号或运行配置标记已变化，请核对原会话绑定。', engine);
      if (problem.reason === 'unidentified_profile') return tr('无法核实 {0} 的当前账号。', engine);
      return tr('请在服务器登录 {0} 后重试。', engine);
    case 'quota':
      return problem.reason === 'rate_limited' ? tr('请求过于频繁，请稍后重试。') : tr('{0} 额度已用完。', engine);
    case 'permission':
      return tr('当前权限不足，请检查成员和服务器权限。');
    case 'missing':
    case 'configuration':
      return knownReason(problem.reason) ?? tr('请检查服务器上的引擎配置。');
    default:
      return tr('未能恢复会话，可从上次中断处重试。');
  }
}

// Reconciling delivery never implies permission to resend. A manual review
// remains a distinct action, including when an older server omits diagnostics.
export function recoveryNotice(s: Frame, provider?: Member['provider']): Notice | undefined {
  const engine = providerName(provider);
  const r = s.recovery;
  if (r?.status === 'checking')
    return { short: tr('正在核对'), message: tr('正在核对上条消息是否已送达，无需重发。') };
  if (r?.status === 'running')
    return { short: tr('执行中'), message: tr('{0} 仍在执行，正在等待本轮结果。', engine) };
  if (s.review) {
    const { diagnostic, outcome } = s.review;
    if (s.review.reason === 'verification_required' && s.review.provider === 'claude') {
      return {
        short: tr('账号待验证'),
        message: tr('Claude 账号需要验证，暂时无法回复。') + (s.review.verificationOnly
          ? tr('本轮未调用工具。完成验证后请恢复会话，原消息不会自动重发。')
          : tr('核对本轮操作后再恢复，原消息不会自动重发。')),
        attention: true, review: true,
      };
    }
    let message = tr('暂时无法确认上轮结果，请核对后再继续。');
    if (outcome === 'completed') message = tr('上轮已结束，请核实工具操作和消息回执。');
    if (outcome === 'interrupted') message = tr('上轮已中断，请检查已完成的操作。');
    if (outcome === 'failed') {
      const why =
        diagnostic && ['login', 'quota', 'configuration', 'permission'].includes(diagnostic.category)
          ? failedMessage(diagnostic, engine)
          : tr('上轮执行失败。');
      message = why + ' ' + (s.review.reason === 'tool_description_too_long'
        ? tr('原消息不会自动重发。') : tr('请检查已完成的操作，原消息不会自动重发。'));
    }
    return {
      short: tr('需核对'),
      message,
      attention: true,
      review: true,
      action: s.review.canRecheck ? 'recheck' : undefined,
    };
  }
  if (!r) return;
  if (s.paused) return { short: tr('已暂停'), message: tr('已暂停新的执行。'), action: 'resume' };
  if (r.status === 'failed')
    return { short: tr('待重试'), message: failedMessage(r, engine), attention: true, action: 'retry' };
  if (r.status === 'waiting' || r.category === 'busy')
    return {
      short: tr('等待会话'),
      message: tr('其他客户端正在使用此会话，空闲后自动继续。'),
      action: 'retry',
    };
  return {
    short: tr('恢复中'),
    message: tr('{0} 暂时不可用，正在自动重试。', engine),
    action: 'retry',
  };
}
