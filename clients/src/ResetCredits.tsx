import { useState } from 'react';
import { operationId, type Engine, type Results } from './api.ts';
import { useUI } from './context.ts';
import { code, explain } from './errors.ts';
import { locale, tr, translated } from './locale.ts';

const outcomes = translated({
  reset: 'Codex 已确认重置额度。',
  nothingToReset: '当前没有可重置的额度，未使用重置卡。',
  noCredit: 'Codex 未找到可用的重置卡。',
  alreadyRedeemed: '这张重置卡已使用。',
  selectionChanged: '账号或可用卡片已变化，未提交重置。',
  unsupported: '当前 Codex 版本不支持使用重置卡。',
  unconfirmed: '未能确认重置结果。请先核对额度和卡片状态，不会自动重试。',
});

function localTime(ms: number) {
  return new Date(ms).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
}

export function ResetCredits({ engine, ready }: { engine: Engine; ready: boolean }) {
  const { api, data, client, open, online, say } = useUI();
  const [stale, setStale] = useState<Engine['resetCards']>();
  const { resetCards: cards, resetCredits: count, resetCreditsExpireAt: earliest } = engine;
  if (count === undefined) return null;
  const summary = <>{tr('可用额度重置次数')} · {count}</>;
  const expiry = count > 0 && earliest !== undefined &&
    tr(engine.resetCreditsPartial ? '已知最早到期 {0}' : '最早到期 {0}', localTime(earliest));
  if (!count || !cards?.length) return <small>{summary}
    {expiry && <><br />{expiry}</>}
    {count > 0 && <><br />{tr('未获得可指定使用的卡片信息。')}</>}
  </small>;
  const canChoose = data.account?.manage && cards.some(card => card.selection);

  function confirm(selection: string, label: string) {
    const id = operationId();
    open({
      kind: 'confirm',
      title: tr('使用这张 Codex 重置卡？'),
      description: label + '\n\n' + tr('确认后会消耗 1 次重置机会，影响服务器上共用此账号的所有会话。使用后无法撤销。'),
      action: tr('确认使用 1 次'),
      onConfirm: async () => {
        let outcome: Results['redeemReset']['outcome'];
        try {
          ({ outcome } = await api.call('redeemReset', { selection, id }));
        } catch (error) {
          if (['server_busy', 'device_admin_required', 'login_required'].includes(code(error))) {
            say(explain(error));
            return;
          }
          outcome = 'unconfirmed';
        }
        // Only refresh the read side, even on a timeout. Never resend a redemption.
        setStale(cards);
        try {
          await client.refreshCodexAfterReset();
          say(outcomes[outcome]);
        } catch {
          say(outcomes[outcome] + ' ' + tr('用量刷新失败，请手动刷新引擎。'));
        }
      },
    });
  }
  return <details className="reset-cards">
    <summary>
      {summary} <span className="accent">{canChoose ? tr('查看并使用') : tr('查看卡片')}</span>
      {expiry && <small>{expiry}</small>}
    </summary>
    {engine.resetCreditsPartial && <small>{tr('引擎仅返回部分卡片明细。')}</small>}
    {!data.account?.manage && <small>{tr('仅管理设备可使用重置卡。')}</small>}
    {cards === stale && <small>{tr('用量刷新失败，请手动刷新引擎。')}</small>}
    {cards.map((card, index) => {
      const title = card.title || tr('Codex 重置卡');
      const name = cards.length > 1 ? `${title} · #${index + 1}` : title;
      const expiry = card.expiresAt === null ? tr('无到期日') : tr('{0} 到期', localTime(card.expiresAt));
      const grant = card.grantedAt === undefined ? '' : ' · ' + tr('{0} 获得', localTime(card.grantedAt));
      const { selection } = card;
      return <div key={selection ?? index} className="reset-card">
        <div className="row">
          <strong className="fill">{name}</strong>
          {data.account?.manage && selection && <button type="button" className="secondary"
            disabled={!ready || !online || !engine.signedIn || cards === stale}
            onClick={() => confirm(selection, name + '\n' + expiry + grant)}>
            {tr('使用这张卡')}
          </button>}
        </div>
        <small>{expiry}{grant}</small>
        {card.description && <small>{card.description}</small>}
        {data.account?.manage && !selection && <small>{tr('未获得可指定使用的卡片信息。')}</small>}
      </div>;
    })}
  </details>;
}
