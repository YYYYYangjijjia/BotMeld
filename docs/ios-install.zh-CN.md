# 在 iPhone 上安装 BotMeld 开发版

[返回首页](https://github.com/YYYYYangjijjia/BotMeld/blob/main/README.zh-CN.md) · [English](ios-install.md) · [构建与分发说明](ios-distribution.md)

当前提供未签名的 IPA，需在手机上签名安装。下面以第三方工具 [siboot](https://github.com/FrizzleM/siboot) 为例。**已有 siboot 且 Loopback 可用？直接跳到[添加应用源](#添加应用源)。** 已安装 BotMeld 的用户请看[更新和续签](#更新和续签)。

## 准备手机

1. 在「设置 → 通用 → 关于本机」查系统版本。按 [siboot 的要求](https://github.com/FrizzleM/siboot/tree/main/ashell)，**iOS 27 及以上**可尝试全程在手机配对。**iOS 17–26** 先用电脑为这台手机[生成并导入配对文件](https://github.com/FrizzleM/siboot/tree/main/ashell#below-ios-27-a-pairing-file-from-a-computer)，跳过后面的「Pair with siboot」。更早版本未验证此安装方式。
2. 连上 Wi-Fi，从 App Store 安装 [a-Shell mini](https://apps.apple.com/app/id1543537943) 和 [WireGuard](https://apps.apple.com/app/id1441195209)。准备一个你自己控制、能完成双重认证的 Apple 账号即可。建议用独立副账号，手机上的 iCloud 和 App Store 可保留原账号。无需另装 SideInstaller。
3. 在「设置 → 隐私与安全性」底部找「[开发者模式](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)」。若有，打开后按提示重启，解锁再确认。**如果整项都没有，先继续下面的步骤**，等 siboot 请求配对时再检查。

## 配置 siboot 和 Loopback

1. 在 Safari 打开 [siboot 官方安装说明](https://github.com/FrizzleM/siboot/tree/main/ashell)，核对发布者和安装脚本。确认信任后，把其中的安装命令复制到 **a-Shell mini**，按回车。允许「本地网络」访问。下次在 a-Shell mini 输入 `siboot` 即可重开。
2. 若页面显示 **Loopback off**，点 **Set up Loopback → Save Loopback.conf**，把文件保存到「文件」。打开 WireGuard，点 **＋ → 从文件或压缩包新建**，导入刚保存的配置，允许添加 VPN 并开启 **Loopback**。按钮文字可能随版本变化，见[上游配置说明](https://github.com/FrizzleM/siboot/tree/main/ashell#loopback-wireguard)。
3. 回到 siboot 点 **Check again**。Loopback 只用于本机安装，可能替换你原来使用的 VPN。安装结束后恢复日常网络，无需在 Linux 服务器配置 WireGuard。

## 添加应用源

在 **Tools → Sources → Add a source** 粘贴完整地址。

```text
https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/ios-catalog/source.json
```

点 **Add → Refresh sources**，在页面上方 **Apps** 中选 **BotMeld → Get / Install**。核对原始应用标识 `app.botmeld.mobile`。这条路径不需要登录 GitHub，也不需要自己去 Actions 找文件。

如果下方出现了源地址，但上方只有其他应用，先用 Safari 打开地址，确认能读到包含 BotMeld 的 JSON。检查复制时有无空格或断行，确认网络可以访问 GitHub，再刷新。也可从[发布列表](https://github.com/YYYYYangjijjia/BotMeld/releases)找到 `ios-v` 开头的预发布，下载 IPA 并核对对应的 SHA-256，在 siboot 的 **Install** 选择自定义 IPA → **Choose an IPA**。不要解压 IPA。

## 配对、签名和信任

1. 首次安装若提示 **Start pairing**，点击并保留画中画。出现 **Waiting for Settings** 时，打开「设置 → 隐私与安全性 → 开发者模式」。若尚未开启，按提示开启、重启并确认，然后重新连接 Wi-Fi、开启 Loopback、返回 siboot 继续安装。
2. 在开发者模式页底部点 **Pair with siboot**，在系统界面输入锁屏密码和画中画显示的六位码。配对成功后回到 a-Shell mini，保持前台。
3. 确认你信任该第三方安装器后，在手机上自行完成 Apple 账号登录、双重认证和团队选择。等安装完成。若提示撤销另一台设备使用的证书，先取消并核对，避免使原设备上的应用失效。不要把账号密码、验证码或配对文件发给 Agent。
4. 如果打开 BotMeld 时系统提示开发者未受信任，到「设置 → 通用 → VPN 与设备管理」核对签名账号，只信任自己的签名。打开 BotMeld。

**找不到开发者模式或配对入口？** 保持 siboot 的等待画中画，检查 Wi-Fi、Loopback 和「设置 → 隐私与安全性 → 本地网络 → a-Shell mini」。退出该设置页再进入，仍无效可重启后重试。若整个开发者模式入口仍未出现，不要反复重签。记录 iOS 和 siboot 版本，查看[上游配对说明](https://github.com/FrizzleM/siboot/tree/main/ashell)及 [Apple 指南](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)。部分设备可能需要借助电脑触发开发者模式。系统升级不保证能解决。

## 连接自己的服务器

恢复日常网络。向部署 Agent 获取手机可访问的 **HTTPS 基地址**，保留路径前缀，末尾不加 `/v1`。应用源只负责下载安装包。

在已配对的管理设备上，打开「设置 → 服务器与设备 → 配对另一台设备」。手机扫描一次性二维码，或手动输入地址和整段 `BM1.` 配对码。若这是首台设备，从服务器私有终端获取配对码。每台设备单独取码，三分钟内用一次。核对地址、命名手机并连接。试发一条消息，回到前台后检查历史是否补齐。

## 更新和续签

| 想做什么 | 在哪里操作 |
| --- | --- |
| 安装 BotMeld 新版 | 在 siboot 的 **Tools → Sources** 刷新，选 BotMeld 新版，沿用原账号、团队与应用身份覆盖安装。保留旧应用直到更新成功。客户端会检查版本，安装仍需确认 |
| 保持当前版本可用 | [免费签名通常有效 7 天](https://github.com/FrizzleM/siboot/tree/main/ashell#refreshing-from-shortcuts)。到期前连接 Wi-Fi 和 Loopback，在 **My apps** 刷新并核对到期日。即使没有新版本也需要续签 |
| 减少手动续签 | 先手动成功一次，再按[快捷指令说明](https://github.com/FrizzleM/siboot/tree/main/ashell#refreshing-from-shortcuts)设置连接 Loopback、等待 3 秒、在前台打开 a-Shell 执行 `siboot refresh`。它会续签该工具管理的所有应用。解锁状态下测试，定期核对结果 |
| 过期或启动失败 | 先保留应用，检查网络、配对和账号，尝试手动续签或用相同身份覆盖安装。若设备凭据发生变化，重新配对并撤销旧设备 |

`siboot update` 更新的是安装器本身。开发版不能保证静默更新、无人值守续签或锁屏后的远程推送。
