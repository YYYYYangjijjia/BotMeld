# Install BotMeld on Android

[简体中文](#安卓安装与更新) · [Server setup](install-agent.md) · [Home](https://github.com/YYYYYangjijjia/BotMeld/blob/main/README.md)

1. Use Android 7 or later with an up-to-date system WebView. Find the newest published `android-vX.Y.Z` in [GitHub Releases](https://github.com/YYYYYangjijjia/BotMeld/releases). Download `BotMeld-X.Y.Z-android.apk` and its matching `.sha256`. Compare the APK’s SHA-256 before opening it. GitHub’s **Latest** link normally opens the Windows release.
2. If prompted, allow installs from the app opening the APK. You can turn off that permission after installation. For later updates, open **Me → About and updates** and check for updates. The app checks the download, package, version and signing identity. Android asks you to confirm installation. Keep your existing installation if verification fails.
3. Ask for your server’s trusted HTTPS base address, including its prefix and without `/v1`. The phone must be able to reach it over HTTPS and WSS. For the first device, enter the full `BM1.` invitation from the private Linux console. For subsequent devices, a paired manager can generate a QR code or invite. Each works once within three minutes. Never send the code or screenshot to a chat.
4. Check that messages arrive on your intended network and catch up after a brief disconnect. For optional dictation, allow microphone access. If chat works but key sync reports a missing endpoint, check the [proxy configuration](install-agent.md#https-proxy-checklist). Server relay remains available when configured.

## 安卓安装与更新

[中文首页](https://github.com/YYYYYangjijjia/BotMeld/blob/main/README.zh-CN.md) · [部署 Server](../server/README.md) · [配对与权限](mobile-phase-1.md#第一次连接)

**首次安装**　使用 Android 7 或以上版本并更新系统 WebView。在 [GitHub Releases](https://github.com/YYYYYangjijjia/BotMeld/releases) 找最新公开的 `android-vX.Y.Z`。下载同一条目中的 `BotMeld-X.Y.Z-android.apk` 和同名 `.sha256`，核对摘要后安装。若系统询问，允许打开 APK 的应用发起安装，装好后可关闭这项授权。GitHub 的 Latest 通常指向 Windows。

**连接**　手机可作为首台设备。填写手机能访问的 HTTPS 地址，例如 `https://server.example.com/botmeld`，保留路径，不加 `/v1`。在 Server 私有终端取完整的 `BM1.` 配对码。已有管理设备时，可在「设置 → 服务器与设备 → 配对另一台设备」生成邀请，手机扫码或手动输入。每份三分钟内只能用一次，别把配对码或截图发到聊天里。Windows 只连 SSH 且未获知 HTTPS 地址时可能只显示文字码。

**验证**　在实际使用的 Wi-Fi 或蜂窝网络上检查消息实时到达，短暂断网后能补齐。能配对但消息不刷新，检查代理的 WSS。只有[语音密钥同步](speech-server.md)提示缺少接口时，先检查[代理请求头](../server/README.md#https-接入)，已配置的 Server 转发仍可使用。

**覆盖升级**　在「我的 → 关于与更新」检查更新。默认自动检查，可选择自动下载。应用会校验文件、包名、版本和签名，安装仍需系统确认。若提示允许 BotMeld 发起安装，授权后返回再点安装。校验失败时保留原应用并核对来源，卸载可能丢失本机配对和草稿。
