import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.botmeld.mobile',
  appName: 'BotMeld',
  webDir: 'build/ui',
  ios: { loggingBehavior: 'none', contentInset: 'never', preferredContentMode: 'mobile' },
  android: { allowMixedContent: false, loggingBehavior: 'none', webContentsDebuggingEnabled: false },
  plugins: { SystemBars: { insetsHandling: 'native' } },
};
export default config;
