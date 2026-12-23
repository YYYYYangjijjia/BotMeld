import { digest, record, type Dict } from '../common.ts';

type Card = {
  title?: string;
  description?: string;
  grantedAt?: number;
  expiresAt: number | null;
  selection?: string;
};
type Summary = {
  resetCredits?: number;
  resetCreditsExpireAt?: number;
  resetCreditsPartial?: boolean;
  resetCards?: Card[];
};

function millis(seconds: unknown) {
  if (typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 253402300799)
    return seconds * 1000;
}

function resetOwner(account: unknown, accountId: unknown) {
  if (!record(account) || account.type !== 'chatgpt') return;
  const id = typeof accountId === 'string' ? accountId : undefined;
  const email = typeof account.email === 'string' ? account.email : undefined;
  if (id || email) return [id, email, account.workspaceName];
}

// Keep native IDs local to this read. A selection stays valid across list reordering,
// but never follows a different login, workspace or replacement card.
export function resetCredits(account: unknown, result: Dict) {
  const summary: Summary = {};
  const ids = new Map<string, string>();
  const resets = result.rateLimitResetCredits;
  if (!record(resets) || typeof resets.availableCount !== 'number' ||
      !Number.isSafeInteger(resets.availableCount) || resets.availableCount < 0) return { summary, ids };
  summary.resetCredits = resets.availableCount;
  if (!summary.resetCredits || !Array.isArray(resets.credits)) return { summary, ids };

  const owner = resetOwner(account, result.accountId);
  const cards: Card[] = [];
  const now = Date.now();
  for (const row of resets.credits) {
    if (!record(row) || row.status !== 'available') continue;
    const expiresAt = row.expiresAt === null ? null : millis(row.expiresAt);
    if (expiresAt === undefined || (expiresAt !== null && expiresAt <= now)) continue;
    const card: Card = { expiresAt, grantedAt: millis(row.grantedAt) };
    if (typeof row.title === 'string') card.title = row.title.trim().slice(0, 160);
    if (typeof row.description === 'string') card.description = row.description.trim().slice(0, 800);
    if (owner && row.resetType === 'codexRateLimits' && typeof row.id === 'string' && row.id.trim()) {
      card.selection = digest(['codex-reset', owner, row.id, card.grantedAt, expiresAt]);
      if (ids.has(card.selection)) continue;
      ids.set(card.selection, row.id);
    }
    cards.push(card);
  }
  cards.sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) ||
    (a.grantedAt ?? 0) - (b.grantedAt ?? 0) || (a.selection ?? '').localeCompare(b.selection ?? ''));
  if (cards[0]?.expiresAt) summary.resetCreditsExpireAt = cards[0].expiresAt;
  if (cards.length !== summary.resetCredits) summary.resetCreditsPartial = true;
  summary.resetCards = cards;
  return { summary, ids };
}
