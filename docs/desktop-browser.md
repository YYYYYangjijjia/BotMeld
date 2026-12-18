# Windows 工作栏网页

在右栏点地球图标，输入网址，按 Enter。支持前进、后退、刷新、停止和在系统浏览器打开。Ctrl+L 选中地址。聊天中的普通 HTTPS 链接也能直接在右栏打开。按住 Ctrl 或 Command 再点击链接，或从对话框中打开链接，沿用系统浏览器确认流程。

网页模式上排是返回工作面板、网页标签、新建、展开和关闭右栏，下排是地址与导航。点击加号新建，按方向键切换聚焦的标签，中键关闭。网页内按 Ctrl+T、Ctrl+Tab 和 Ctrl+W 可新建、切换和关闭。每个窗口最多 12 页，后台页静音。

这个页面属于当前用户的本机客户端。切换 Bot、查看文件、收起右栏后，再点地球图标即可回到原网页，表单和滚动位置留在页面中。收起时网页静音，网页自身的任务可能仍在运行。每个标签有自己的历史，同一窗口的网页共用临时站点数据。关闭最后一个标签才清理这些数据。关闭工作台、退出账户或重新载入客户端也会结束会话。已向网站提交的数据不受本机清理影响。

## 打开范围

- 普通域名补全 HTTPS。允许手动访问本机回环地址的 HTTP 开发服务。此处 `localhost` 指运行客户端的电脑。其他 HTTP 地址由用户确认后交给系统浏览器处理。地址栏不自动向搜索引擎发送文本。
- 网页不获得 BotMeld 连接信息或本机浏览器已有的登录态。允许的网页新窗口链接在侧栏新标签打开，保留原页且不给新页 opener。空白或带表单提交的弹窗、自动下载、网站申请的系统权限和自定义协议被拒绝。部分登录流程、下载和依赖设备能力的网站需要在系统浏览器中完成。输入账号信息前请自行核对目标网站。
- 这里只实现[浏览器协作场景 J1](../prototype/requirements.md#j--浏览器协作)的个人浏览部分。Bot 和 Worker 不能获取页面、输入、Cookie 或控制权。[共享浏览器方案](project-integration.md)需要单独授权、受管浏览器及操作版本检查，未在此实现。项目 HTML 文件继续使用[静态预览](file-previews.md)。

## 隔离与验证

主进程用 [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view) 承载网页，按 [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security) 开启沙箱和上下文隔离。远程页面没有 preload、Node、应用桥或调试接口。独立的[内存会话](https://www.electronjs.org/docs/latest/api/session)不注册应用协议。关闭时销毁页面、清理连接和站点数据，清理失败时阻止复用。只有工作台本地主框架能发出受限导航和位置指令。弹出设置或审批对话框时隐藏原生网页视图，防止遮住操作。

多标签参考 OpenMausBot 的 `electron/browser-pane-main.mjs`，只复用每个标签一个视图的思路，另外实现了本机来源检查和临时分区清理。隔离主参考 T3 Code 的 `apps/desktop/src/preview/BrowserSession.ts`、`WebviewPreferences.ts`，沿用分区隔离与单独授权思路。桌面端使用独立原生视图，省去网页预载和页面选择器。Agentix 的 `PaneSafariBar.swift` 将网址编辑、刷新和停止放在紧凑导航栏，原生控件需要重新实现。OpenMausBot 的 `src/lib/browser-address.ts`、`browser-control.ts` 将地址解析与远程控制分开，后者需要流式传输和控制交接协议，留给受管浏览器。以上对比来自固定版本源码，未运行参考应用。

`clients/test/browser.test.ts` 检查网址边界，`clients/test/flows.e2e.ts` 的 `private browser` 在隔离的本机服务中验证页面权限、跨来源拦截、前进后退、页面保留、对话框让位和关闭后的站点数据清理。
