const repo = 'YYYYYangjijjia/BotMeld';
export const catalogUrl = 'https://raw.githubusercontent.com/' + repo + '/ios-catalog/source.json';
export type IOSVersion = { installed: string; catalog: unknown };
export type IOSUpdate = { installed: string; next: string; notes: string; page: string };
const version = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
export function iosUpdate({ installed, catalog }: IOSVersion): IOSUpdate | undefined {
  if (!version.test(installed)) throw Error('invalid_version');
  const app = (catalog as {apps?: {bundleIdentifier?: string; versions?: Record<string, unknown>[]}[]})?.apps?.[0];
  const latest = app?.versions?.[0];
  const next = latest?.version, build = latest?.buildVersion;
  const page = 'https://github.com/' + repo + '/releases/';
  if (app?.bundleIdentifier !== 'app.botmeld.mobile' || !latest ||
    typeof next !== 'string' || !version.test(next) ||
    typeof build !== 'string' || !/^[1-9]\d*$/.test(build) ||
    typeof latest.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(latest.sha256) ||
    latest.downloadURL !== page + 'download/ios-v' + next + '/BotMeld-' + next + '-' + build + '-iphoneos-unsigned.ipa')
    throw Error('invalid_catalog');
  const current = installed.split('.').map(Number);
  const diff = next.split('.').map((n,i) => Number(n) - current[i]!).find(n => n !== 0);
  if (diff && diff > 0)
    return { installed, next, notes: typeof latest.localizedDescription === 'string' ? latest.localizedDescription.slice(0, 1200) : '', page: page + 'tag/ios-v' + next };
}

export function updateDue(last: number, now: number, failed: boolean) {
  return !last || now < last || now - last >= (failed ? 30 * 60 : 6 * 3600) * 1000;
}
