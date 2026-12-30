import type { Home, Member } from './api.ts';
import { locale, tr } from './locale.ts';

export function memberAudience(home: Home, member?: Member) {
  if (member?.scope.kind !== 'private') return tr('仅此成员可检索');
  if (home.workerMemorySharing)
    return locale() === 'en' ? 'This assistant and all its Workers' : '此助手和直属 Worker 可检索';
  if (member.role === 'worker') return tr('仅此成员可检索');
  return home.workerResidency ? tr('此助手和临时 Worker 可检索') : tr('此助手和私有 Worker 可检索');
}
