# Install the BotMeld developer build on iPhone

[Home](https://github.com/YYYYYangjijjia/BotMeld/blob/main/README.md) · [简体中文](ios-install.zh-CN.md) · [Build and distribution notes](ios-distribution.md)

BotMeld publishes an unsigned IPA that you sign on your device. This guide uses [siboot](https://github.com/FrizzleM/siboot), a third-party installer. **Already have siboot and Loopback?** [Add the app source](#add-the-app-source). Already installed? [Update or renew](#updates-and-renewal).

## Prepare the phone

1. Find your iOS version under **Settings → General → About**. According to [siboot’s requirements](https://github.com/FrizzleM/siboot/tree/main/ashell), iOS 27 and later support pairing on the device. On iOS 17–26, [create and import a pairing file](https://github.com/FrizzleM/siboot/tree/main/ashell#below-ios-27-a-pairing-file-from-a-computer) for this phone using a computer. Skip the **Pair with siboot** step below. Earlier versions are unverified for this route.
2. Connect to Wi-Fi. Install [a-Shell mini](https://apps.apple.com/app/id1543537943) and [WireGuard](https://apps.apple.com/app/id1441195209) from the App Store. Have an Apple Account you control ready for two-factor authentication. Consider a separate signing account. You can keep using your current accounts for iCloud and the App Store. SideInstaller is optional.
3. Look for [Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device) near the bottom of **Settings → Privacy & Security**. If available, enable it, restart, unlock and confirm. **If the entire entry is missing, continue** and check again while siboot is waiting to pair.

## Set up siboot and Loopback

1. Open the [official siboot instructions](https://github.com/FrizzleM/siboot/tree/main/ashell) in Safari. Review the publisher and script before running the installation command in **a-Shell mini**. Allow local network access. Enter `siboot` in a-Shell mini to open it again later.
2. If you see **Loopback off**, use **Set up Loopback → Save Loopback.conf** to save the configuration to Files. In WireGuard tap **+ → Create from file or archive**, import that file, approve the VPN configuration and turn on **Loopback**. Labels may vary. See [Loopback instructions](https://github.com/FrizzleM/siboot/tree/main/ashell#loopback-wireguard).
3. Go back to siboot and tap **Check again**. This tunnel lets the installer reach your phone. It may replace an active VPN. Restore your normal connection after installation. The Linux host needs no WireGuard changes.

## Add the app source

Go to **Tools → Sources → Add a source** and paste this address on one line.

```text
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/ios-catalog/source.json
```

Tap **Add → Refresh sources**. In **Apps** at the top, choose **BotMeld → Get / Install**. Verify the original identifier `app.botmeld.mobile`. This route needs no GitHub login or Actions artifact.

If the address appears under Sources but the app is missing, open the address in Safari and check for JSON containing BotMeld. Check for stray spaces or line breaks and refresh once GitHub is reachable. Alternatively, open an `ios-v` prerelease under [Releases](https://github.com/YYYYYangjijjia/BotMeld/releases), download the IPA and verify the matching SHA-256 digest. In siboot select **Install**, choose a custom IPA and tap **Choose an IPA**. Keep the IPA intact.

## Pair, sign and trust

1. When prompted, tap **Start pairing** and leave the picture-in-picture window open. While it says **Waiting for Settings**, open **Settings → Privacy & Security → Developer Mode**. If needed, enable it, restart and confirm. Reconnect Wi-Fi and Loopback, then return to siboot to continue.
2. At the bottom of Developer Mode, choose **Pair with siboot**. Enter the phone passcode and the six-digit code from the floating window in iOS Settings. Return to a-Shell mini and keep it in the foreground.
3. Proceed only if you trust the installer. Complete Apple sign-in and two-factor authentication on the phone, select your team if prompted and let installation finish. Cancel any request to revoke another device’s signing certificate until you know the impact. Keep credentials, codes and pairing files out of agent chats.
4. If iOS reports an untrusted developer, check **Settings → General → VPN & Device Management**. Trust only your own verified signing identity. Open BotMeld.

**Missing Developer Mode or the pairing button?** While the pairing window is active, check Wi-Fi, Loopback and **Settings → Privacy & Security → Local Network → a-Shell mini**. Leave the settings page and reopen it. Try restarting and pairing again. If the entry still does not appear, check the exact iOS and siboot versions against [siboot’s guide](https://github.com/FrizzleM/siboot/tree/main/ashell) and [Apple’s instructions](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device). You may need a computer to expose the setting. An OS update alone is no guarantee.

## Connect to your server

Restore your usual network. Ask the deployment agent for the **HTTPS base address** reachable from your phone. Keep the path prefix and omit `/v1`. The app source above is only for downloads.

On a paired management device, open the server and device settings and invite another device. Scan its one-time QR code in BotMeld or enter the address and complete `BM1.` code manually. For the first device, use the private server terminal. Each device needs its own single-use code, valid for three minutes. Check the address, name the phone and connect. Try a message and check that history catches up when you reopen the app.

## Updates and renewal

| Goal | Steps |
| --- | --- |
| Install a new BotMeld version | Refresh **Tools → Sources** in siboot and install the new version over the current app. Keep the same account, team and app identity. BotMeld checks for releases. Confirm installation in the installer |
| Keep this build working | [Free signatures typically last seven days](https://github.com/FrizzleM/siboot/tree/main/ashell#refreshing-from-shortcuts). Before expiry, enable Wi-Fi and Loopback, refresh under **My apps**, and verify the new date even when no update is available |
| Automate renewal attempts | After a successful manual refresh, follow the [Shortcuts guide](https://github.com/FrizzleM/siboot/tree/main/ashell#refreshing-from-shortcuts). Connect Loopback, wait three seconds, then open a-Shell in the foreground to run `siboot refresh`. This renews all apps managed by siboot. Test while unlocked and check results periodically |
| Recover after expiry | Keep the app installed. Check connectivity, pairing and sign-in, then refresh or reinstall with the same identity. If credentials change, pair again and revoke the old device |

`siboot update` upgrades the installer itself. Silent updates, unattended renewals and background push delivery are not guaranteed.
