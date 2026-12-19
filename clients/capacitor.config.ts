import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.botmeld.mobile',
  appName: 'BotMeld',
  webDir: 'build/ui',
  ios: { contentInset: 'never', preferredContentMode: 'mobile' },
  android: { allowMixedContent: false },
};
export default config;
