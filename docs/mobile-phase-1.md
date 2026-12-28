# Mobile Phase 1 · 试用和验收

Windows、iOS 和 Android 共用客户端代码。每台手机要能直接访问自己的 HTTPS 入口，Windows 可以离线。安装请看 [Android APK](android-install.md#安卓安装与更新) 和 [iOS 签名与续签](ios-install.zh-CN.md)。下文保留早期版本的验收记录。

## 0.6.39 开发验收

- Android 优先在 GitHub 托管的 Android 16（API 36）模拟器验证安装、上版升级、同版覆盖和 WebView。保留移动端原有折叠、回弹和键盘动效。检查刷新时左栏与首行的间距，以及右栏回弹中途反向拖动的实际位移。
- Android 和 iOS 保持工作台事件订阅。亮屏后沿用健康连接，Android 有待重试的连接时立即重试，页面用自己的游标补收。连续 1.8 秒未恢复连接或未完成补收才显示提示。权限失效仍立即锁定。切换身份或权限变化时不复用旧待办。
- 两端已同意听写后，按下即请求麦克风，同时读取项目语音设置。手势确认且设置允许后，按顺序送出本次暂存的音频。取消、禁用、超限或超时均不提交残缺录音。首次授权和硬件启动前的声音无法补录。浏览器测试注入首帧和尾帧，不能代替真实设备的拾音测试。
- 待处理卡片按该请求的实际路径显示来源。委派链从接收提醒的 Bot 指向执行者。手机可查看侧栏并直接打开原请求。没有委派时仍显示委派协作数量。普通消息的跳转和已读逻辑保持独立。

## Android 本地试装 · 0.6.36 开发基线

Android 使用同一套 React 页面、[移动桥接](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/src/mobile.ts)、草稿队列和历史补收逻辑。Android 原生部分见 [BotMeldPlugin](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/android/app/src/main/java/app/botmeld/mobile/BotMeldPlugin.java)。仅使用 HTTPS 和 WSS，保留地址的路径前缀，拒绝重定向。协议 1 与 Server 0.6.35 兼容。配对凭据通过 Android Keystore 中的密钥加密，保存到不备份的私有目录。网页只能取得设备摘要。草稿保存在不备份目录，历史与预览按实例和设备分开缓存，系统可回收缓存。

按[版本与构建规范](versioning.md)准备 Node 24、两端锁定依赖、JDK 21、Android SDK Platform 36、Build Tools 35.0.0 和 platform-tools。设置 `JAVA_HOME`、`ANDROID_HOME` 和 PATH。构建脚本使用仓库的 Gradle Wrapper，单独复制会被 Gradle 写入的 Capacitor Android 模块，并在本轮生成启动图标。测试使用 OpenSSL 和 Playwright Chromium。可用 `BM_CHROMIUM` 指定已有 Chromium 可执行文件。

```bash
node scripts/build-run.mjs check android -- npm run verify --prefix clients
node scripts/build-run.mjs check android -- bash clients/scripts/android-build.sh --test
node scripts/build-run.mjs check android -- bash -ec 'cd clients && npm run build:ui && node --test test/android.e2e.ts'
run=$(node scripts/build-run.mjs build android -- bash clients/scripts/android-build.sh --apk)
cat "$run/built.json"
```

- 在 `$run/work/release/` 取调试 APK。包名为 `app.botmeld.mobile`，最低 API 24、目标 API 36，使用更新的系统 WebView。版本号读取客户端 package.json，versionCode 为 `((major × 1000 + minor) × 1000 + patch) × 100 + rank`，beta 的 rank 为 1–98，正式版本为 99。本地调试包沿用源码版本，不占用发布标签。覆盖安装需保留同一签名，遇到签名冲突先保留原应用和草稿。
- JVM 测试用本机隔离 Server、临时 TLS 证书和内存配对存储，验证 Java 通信、权限修改和撤权。文件测试使用真实临时目录。Chromium 测试模拟 Capacitor 原生回调。三者均不覆盖系统 Keystore 或实际 Android WebView。
- 真机先用 `adb devices` 核对目标，再用 `adb -s <设备序列号> install -r <APK路径>`。按下文「第一次连接」配对，验证冷启动和同签名更新后身份、草稿、聊天、缓存。检查前后台切换、断网新增与撤回、历史阅读位置、审批和撤权。返回键依次检查输入法、语音或选段、弹窗、抽屉和页面层级，主页返回应退到后台。
- 复核系统栏、挖孔、手势导航、横屏与软键盘。另测附件拍摄与选择、多图浏览、保存分享、麦克风、语音中断和通知点击定位。相册直接写入需要 API 29 以上。当前只有应用运行时的本机通知，未接入远程推送。Android 无 iOS 应用源入口。

前台恢复主要参考固定 T3 Code 的 `apps/mobile-nitro/src/connection/appStateWakeups.ts`。Agentix 的页面显隐、OpenMausBot 的邀请读取与 Matrix Rust SDK 的同步状态观察分别用于核对边界。只做了源码比较。BotMeld 继续使用现有协议和游标，OkHttp 通过定时 ping 检测连接，前台按每页 64 条补收，连接更替后丢弃迟到结果。

## 0.3.13 · 连续滑动与项目接入

从「消息」左侧 56 像素内起手向右拖，抽屉随手指展开。短快滑或拖过 40 像素后松手即可打开，反向滑动关闭。三个主页在同一条横向轨道上，页头、正文和悬浮按钮共同移动。底部入口固定，选中指示与页面位移同步。松手吸附或回弹，系统减少动态效果时取消过渡。保留纵向滚动、长按、独立会话行末操作和各页阅读位置。手势分区参考 Agentix，React 客户端使用指针事件和 CSS 位移。

管理设备在「项目 → 接入」打开[服务器目录选择器](project-integration.md#当前可用的项目接入)。可切换已开放位置、收藏、输入路径及预览，逐个确认项目和权限。

## iOS 0.3.9 模型和额度

- 轻点对话右上角的圆环，模型选择和当前额度组优先显示。Antigravity 按所选模型匹配 Gemini 或 Claude/GPT 额度组。跟随引擎时参考当前会话模型或引擎默认模型。Antigravity 内的 Claude 模型与单独的 Claude Code 分开计量。
- 圆环优先显示短时剩余百分比，只有周数据时显示周剩余，任一有效窗口耗尽时显示 0%。未登录、离线、没有有效数据或无法唯一匹配时显示横线。详情页可手动刷新，也能查看其他分组和重置时间。
- 配套 Server 支持在首次对话前查询 Claude Code 额度。进入对话、恢复前台及一轮结束后会检查，短时间内复用同一引擎的请求和结果。前台空闲时每 5 分钟刷新，切到后台暂停。查询不会发送聊天消息。

## 0.3.8 对话和材料

- 常驻 Bot 主会话向左滑或轻点头像打开同一右侧抽屉，长按头像进入成员设置。抽屉宽度为视口的 61.8%，上限 300px。右滑或轻点暗色遮罩关闭。Worker 默认显示前三项，定时任务显示前两项。可横向浏览的图片、表格和代码优先滚动。项目名可以点开项目或长按切换成员。右上角环形额度打开模型详情，未取得有效数据时显示横线。键盘弹出时保留项目入口。Worker 显示执行状态，独立会话保留话题管理。新成员不会自动发欢迎消息。
- iPhone 隐藏网页表单的键盘辅助栏，保留输入法候选区。轻点空白处收起键盘，滚动、长按和切换输入框不触发这一步。键盘弹出时参考 Agentix 的输入区做法，长文达到高度上限后在框内滚动。T3 Code 和 OpenMausBot 的编辑区也有高度限制，未提供可直接复用的 iOS 截图恢复逻辑。
- 键盘明暗参考 Agentix 的原生外观偏好。首次使用跟随系统，在「我的 → 外观」手选浅色或深色后，网页和当前 iOS 窗口共同采用该模式。T3 Code 的系统主题监听和 OpenMausBot 的页面配色只覆盖网页层，BotMeld 通过现有背景色桥接同步 UIKit。第三方输入法可使用自己的皮肤。
- 真机检查时在长草稿中间放置光标，切换中英文键盘、截图和切后台再返回。键盘仍在时检查外框和发送键，键盘收起时检查整屏恢复、页面缩放、草稿及光标。分别在系统浅色、应用深色和相反的组合下打开聊天与搜索输入框，核对键盘明暗。WebKit 自动化仅模拟视口和原生通知。
- 在空白输入区点按输入或使用系统粘贴。加号提供拍照、相册、文件、粘贴及当前会话可用操作。发送前确认缩略图、引用和对象。上传按块计算校验值，服务端返回实际限制。详见[按需读取、交接和回收](../server/README.md#上传缓存及按需读取)。文件的原生解析能力与客户端预览能力各自独立。
- 本机按配对身份缓存图片、附件或服务器文件。可见聊天记录中[自己发送的图片](server-conversations.md#自己发送的图片)可以直接查看已缓存的预览和原图，离线也可用。其他附件详情和服务器文件仍在线复核访问权，有效命中免传文件正文。Windows 图片浮窗支持拖动和调整大小。
- iOS 在「我的 → 本机预览缓存」，Windows 在「附件缓存 → 本机预览缓存」查看目录、占用与文件。0.4.3 的上限为 256 MiB 或 512 份。0.4.7 只限制总容量，默认 1 GiB，每台设备可独立设置为 512–8192 MiB，支持按文件、Bot 或项目批量清理。详见[本机预览缓存](file-previews.md#本机预览缓存)。
- 按住说话，松开将最终文字追加到草稿。左上滑取消本段，右上滑松开后等待最终识别，再通过普通发送路径提交原草稿、转写、引用和附件。轻点进入持续听写，可以暂停、继续、取消和完成。测试权限拒绝、断网、退后台、切换会话、连续补充和定稿超时，核对没有误发或重复提交。
- 用 375 × 667 和 430 × 932 验证常规、紧凑及横屏布局。执行 `clients/test/iteration.e2e.ts`、`mobile-voice.e2e.ts`、`navigation.e2e.ts`。模拟麦克风与识别服务用于验证状态变化。真机另测键盘安全区、相册和文件选择、麦克风、蓝牙及签名覆盖后的数据保留。手机更新与设备配对独立，详见[应用源流程](ios-distribution.md)。
- 语音交互主要参考 Agentix 的移动端手势，借鉴 T3 Code 的录音状态管理。OpenMausBot 的附件处理适合有界提取，Matrix Rust SDK 分离传输与界面的思路适用于多端，均无需引入新的原生依赖。

## 第一次连接

1. 首台设备可直接用 Linux 私有终端中的管理邀请。添加设备时，在已有管理设备上打开「设置 → 服务器与设备 → 配对另一台设备」，按需要选择普通或管理权限，生成一次性配对码。每台设备一份，三分钟内一次有效，不要转发或保存截图。
2. 在手机上扫描或选择配对二维码。识别在本机完成，核对 HTTPS 域名和路径，给每台设备取不同的名字。若没有二维码，手动输入同一实例的 HTTPS 基地址和整段 `BM1.` 邀请，保留路径前缀，末尾不加 `/v1`。电脑仅通过 SSH 或回环地址连接且服务没有声明 HTTPS 地址时，只显示文字码。
3. 打开「消息」，用加号找已有助手或直接新建独立对话。刚创建的团队留在「项目」，与人类实际交流后再出现在最近消息。在 Bot 会话点头像打开抽屉，再点底部入口打开工作面板。点项目名进入项目整页，长按切换成员。长按气泡可引用、复制，自己的消息可编辑或撤回。
4. 在「我的」里设置本机通知并测试。可按 Bot 静音，不影响其他设备。总开关关闭时所有 Bot 都静音。
5. 如果手机丢失，在另一台管理设备上按设备名撤销访问。改名不改变身份。更换签名导致无法读取原凭据时，用新邀请配对并移除旧设备。清除连接会丢弃这台设备未发送的本地草稿和队列。

0.6.39 与 0.6.42 共用协议 1。升级通常保留配对。扫码只传地址和一次性邀请，不传 Apple 账号、长期设备凭据或语音密钥。

## 客户端边界

- [Platform](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/src/platform.ts)统一路由白名单和参数编码。[Client](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/src/client.ts)与 [Api](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/src/api.ts)只处理设备身份摘要、状态、命令和事件。桌面主进程仍负责 SSH、Windows 更新和隔离浏览器。手机加载同一个 Vite 输出目录，使用[手机适配器](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/src/mobile.ts)与[原生插件](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/ios/App/App/BotMeld.swift)。浏览器没有生产凭据接口。
- iOS 只走 HTTPS 与 WSS。先核对邀请的协议和实例，恢复时再核对设备 ID。原生 URLSession 拒绝重定向，令牌留在仅本机解锁后可读的 Keychain 项中。草稿和普通消息离线队列按设备写入受文件保护、排除备份的应用目录。系统文件选择器交回的待发附件只在进程内保留。不要在操作系统结束进程后假设待发文件仍在。
- 冷启动先取工作台快照，再从其游标接收增量。应用进后台时保存草稿并停止语音，已就绪的消息连接尽量保留，iOS 暂停主动心跳。返回前台时同时检测连接和查询已配对设备的事件增量。按序号合并实时事件和分页补收结果，迟到的旧连接或上轮检查结果无效。短时返回继续上次页面，正常补收不切换到重连状态。连接不可用时恢复订阅，前台持续 1.8 秒仍未恢复才显示横幅。断线后普通私聊按原 ID 重投，审批和设备操作不参加重投。超过 15 分钟回到消息页。通知点击优先，按当前权限重新解析，失效请求回到收件箱。进程重启后的默认页仍为消息。
- 手机语音沿用现有麦克风、PCM 分帧、热词与语音服务。[语音输入](speech-server.md)按本机选择直连豆包或经 Server 转发。语音接入令牌不会随安装包分发。WebKit 的权限、音频采样和蓝牙路由仍需实机验证。应用支持系统选择器、附件暂存及共享预览，iOS 专用的文件导出和桌面 SSH 暂未接入。
- iOS 在运行中可显示本地通知。系统可能拒绝或静音。后台连接可能被系统中断，退出后没有 APNs。后续推送需先验证签名权益，再为设备注册独立推送地址，接入相同的通知偏好、领取去重及打开收件箱逻辑。Android 的本地试装流程见本文开头。

## 多设备协议

### 设备权限与会话排序

| 级别 | 配对与管理范围 |
| --- | --- |
| 普通设备 | 聊天、使用已接入的项目、设置本机通知 |
| 管理设备 | 可接入已有项目、管理服务、签发普通或管理邀请、管理非最高权限设备。不能调整其他设备的权限 |
| 最高权限 | 受信任的 Windows 电脑可调整其他设备的级别，或签发 Windows 专用最高权限邀请。移交给另一台已配对的非最高权限 Windows 电脑后，本机降为管理设备。不能单独降级或撤销自己 |

Server 本地管理邀请与受信任 SSH 管理配对在 Windows 上默认取得最高权限。在设备端签发邀请时可显式选择「Windows 电脑 · 最高权限」。普通邀请仍为普通权限，移动端最高为管理设备。平台由客户端声明，实际授权取决于签发者和邀请类型。旧设备迁移保留原级别，已有管理电脑可由 Server 本地管理员通过同一 permission 命令提升。仅向可信设备展示管理配对码。

GET /v1/devices 返回 manage、owner 和 permissionRevision。POST /v1/devices 的 permission 命令指定目标 deviceId、level（standard、manager、owner）和列表中读到的 revision。旧版本写入会被拒绝。实际变化写入 device.permission，废除目标签发的未用邀请，仅让目标事件流重连，设备凭据、游标及本机数据不变。原生操作在异步读取后复核设备级别。普通设备不能保留原生控制权。

在「消息」页向右滑动可展开状态概览，左滑先收起概览。收件箱随列表上下滚动，概览在收件箱移出屏幕后靠上显示。正文左右滑动可以在「消息」「项目」「我的」之间切换，沿用底部按钮的导航状态与各页滚动位置。独立对话从行末时间区域左滑显示归档和删除，触屏上需要点按确认操作。

消息页长按 450 毫秒，滑动时取消菜单。常驻助手使用人类专用的 pinConversation 命令，独立对话沿用 quick 的 pin 与 unpin。Server 保存置顶，设备独立保留显示偏好。常驻助手无侧滑删除动作。普通置顶不改变角色、工作指令或 Worker 生命周期。

参考 OpenMausBot 的逐台管理和侧栏置顶，沿用 T3 Code 对会话权限的复核与分组排序思路。Agentix 的共享访问方式不足以单独撤销一台设备的管理权。Matrix SDK 的设备管理和房间收藏是两种独立操作。这里复用现有设备授权、消息排序和持久化代码，无需引入新的身份服务。

| 入口 | 约定 |
| --- | --- |
| GET /v1/devices | 设备目录包含设备名、平台、版本、在线、最近活跃、能力和前台标志。通知偏好只返回请求设备自己的设置。字段缺失代表旧 Server，空值表示首次从原本机开关迁移 |
| POST /v1/devices | rename 允许修改自己，管理设备可修改其他设备。notifications 提交 enabled、defaultEnabled、bots，成员省略即跟随默认值。Server 从凭据确定当前设备 |
| GET /v1/inbox?messages=1 | 旧调用不增加普通聊天条目。每个会话聚合未读数量、最后消息 ID、版本和原始委托入口。升级不重放旧聊天。每条最终回复完成时才计数，流式增量和中间说明不计数 |
| POST /v1/inbox | readSession 带 sessionId 和已看到的 through 游标。共享已读不消除未决审批。claim 重新检查当前版本、权限、偏好、已读与处理结果，按设备领取一次。ack 单独表示系统接受通知。领取后丢失回执不重弹 |
| GET/POST /v1/device-actions | notification.show 可走原生插件。受管 Bot 通过 device_notify 基于直接用户消息提出一次请求。客户端在「服务器与设备」核对文本、目标和权限，随后由目标端一次领取并报告结果。alarm.create 仍限模拟，不能实际设闹钟 |

设备在线按实时连接计数，断开最后一条才离线，服务重启不能沿用旧在线状态。设备级偏好与消息已读各自持久化。普通通知不放聊天正文。主动设备通知会显示用户批准的标签，可能出现在锁屏。重新连接只考虑最近两分钟内的新提醒，每批最多三条，遗漏的内容可在消息列表和收件箱查看。审批、回复和任务状态仍由 Server 校验。Windows 的系统状态只代表接口可用性，专注助手等策略可能影响实际显示。

## 验收与后续计划

2026 年 12 月 19 日，[开发提交 4bf176d 的 iOS 构建](https://github.com/YYYYYangjijjia/BotMeld/actions/runs/50463645024)通过。Xcode 26.5 生成的 0.3.7 Build 1 为未签名 arm64 iPhoneOS 包，最低部署目标 15.0。下载后再次核验 Mach-O 平台、资源、应用标识、版本、大小和 SHA-256，与候选应用源一致。开发产物保留 14 天，尚未发布稳定应用源。

从该 IPA 取出前端资源及 Capacitor JavaScript 桥，在 Chromium 中用测试适配器替代 Swift，分别连接隔离的 0.3.6 和开发版 Server。两种尺寸均验证了配对、跨端收发、回车换行、点击发送、前台重连和重新打开后恢复草稿。此项使用回环 HTTP、WebSocket 和测试引擎。真实 iOS 网络、Keychain、权限、通知及签名安装仍待手机验收。

- Server 跑 `npm run verify --prefix server`，其中[多设备测试](../server/test/mobile.test.ts)使用本地 HTTP、WebSocket、SQLite 和隔离引擎，覆盖三台设备、并发审批、撤权、延迟回执及重启迁移。
- 共享客户端跑 `npm run verify --prefix clients`，再在有图形会话的主机跑 `npm run test:desktop --prefix clients`。[移动桥接测试](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/test/mobile.test.ts)校验二维码、语音、通知、流与冷启动事件。[客户端联调](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/test/link.test.ts)用实际 Server 和测试投递回调。[手机界面测试](https://github.com/YYYYYangjijjia/BotMeld/blob/main/clients/test/navigation.e2e.ts)模拟屏幕、触摸、软键盘及后台恢复。Linux 上可在 clients 目录执行 `npx --no-install cap sync ios` 和 `npx --no-install cap sync android`。iOS 真机包在 macOS 构建。Android 的安装和升级按本文开头的托管模拟器流程验证。
- 首次真机验收先用 SE 3，依次看安装和冷启动、配对、流式消息、长按引用、小屏键盘、语音、附件、锁屏与断网恢复。再用第二台手机对照 Windows 测试已读、受理同一审批、按 Bot 静音及单机撤权。发送「在这台设备上发一条系统通知，内容为验收完成」，在设备设置核对目标和文字后批准，确认系统实际显示一次。再做续签和覆盖安装，核对身份、设置及草稿。
- 上线前先完成真机回归，备份并升级 Server，分别确认 Windows 自动升级、Android 应用内更新和 iOS 公开分发及应用源。后续再做远程推送、日历与闹钟。每项原生能力单独验收。

### 未来考虑 · 客户端与 Server 多对多连接

目前一个 Server 可以同时连接多个客户端，每个客户端保留一组配对信息。Windows 切换 HTTPS 与 SSH 时仍连接同一个 Server。

未来计划让 Windows、iOS 和 Android 客户端各自同时连接多个 Server，每个 Server 仍可服务多个客户端。界面按 Server 分组展示 Bot、项目、会话和连接状态。用户可以直接打开任一组里的对话，无需先切换当前 Server。

可参考 T3 Code 按环境标识组织连接和会话的方式。每组连接独立配对、同步和重连。凭据、权限、草稿、待发消息和通知按 Server 实例隔离。某个 Server 离线时，其他组仍可正常使用。此项暂不排期。

## 参考取舍

主参考 T3 Code 的平台能力接口和通知邮箱，将系统投递与视图分离。Agentix 的 Swift 通知控制适合 iOS 权限交互，但其应用签名和推送链路不能移植。OpenMausBot 的手机通知协议便于区分平台，直接引入其云端控制面会增加服务依赖。Matrix Rust SDK 的按会话覆盖与独立已读进度用于核对多端语义。BotMeld 复用已有 SQLite、配对、收件箱和命令，未引入第二套同步框架。参考工程不能证明免费重签后的 APNs 权益。具体构建依据见[分发说明](ios-distribution.md#参考取舍)。
