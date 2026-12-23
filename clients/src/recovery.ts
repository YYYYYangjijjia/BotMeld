import { providerName, type Member, type Session } from './api.ts';
import { knownReason } from './errors.ts';
import { tr, translated } from './locale.ts';

type Frame = Pick<Session, 'recovery' | 'review' | 'paused'>;
type Diagnostic = NonNullable<NonNullable<Session['review']>['diagnostic']>;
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
    let message = tr('暂时无法确认上轮结果，请核对后再继续。');
    if (outcome === 'completed') message = tr('上轮已结束，请核实工具操作和消息回执。');
    if (outcome === 'interrupted') message = tr('上轮已中断，请检查已完成的操作。');
    if (outcome === 'failed') {
      const why =
        diagnostic && ['login', 'quota', 'configuration', 'permission'].includes(diagnostic.category)
          ? failedMessage(diagnostic, engine)
          : tr('上轮执行失败。');
      message = why + ' ' + tr('请检查已完成的操作，原消息不会自动重发。');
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
