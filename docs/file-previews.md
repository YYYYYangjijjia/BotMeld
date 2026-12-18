# 工作栏文件与附件预览

在项目工作栏选择「文件」，打开获准的项目文件，或从 Bot 工作栏打开对话附件。两个入口共用预览器。「本地预览」只读取用户在系统对话框中选中的文件。对话和面板指向同一成员时，可以用「添加到消息」把当前副本放进私聊草稿，点击发送才进入原有附件上传流程。「保存副本」下载原始字节，即使查看的是截取的内容。

## 预览能力

- 常用位图在本机解码。PDF 使用随安装包分发的 [PDF.js](https://mozilla.github.io/pdf.js/examples/)，独立 Worker 按页绘制到画布，支持翻页和放大。关闭注释交互、XFA 和外部资源获取。加密文件、特殊字体或编码的页面可能无法正确显示，可保存原件另行查看。
- UTF-8 文本最多展示开头 256 KiB。短 Markdown 复用消息渲染，支持表格和代码块。CSV、TSV 提供表格与原文切换，支持引号、分号和跨行字段。表格限制为 300 行、40 列，约 3,000 个单元格。JSON 可格式化，补丁区分增删。保留原文供核对。
- HTML 通过 [原生净化接口](https://developer.mozilla.org/en-US/docs/Web/API/Element/setHTML) 提取文字和有限结构，只重建允许的标签。忽略样式、属性、链接、脚本和内嵌资源。不支持净化时显示原文。SVG 仅作文本查看。Office、压缩包和其他二进制仍可附加、下载，不承诺排版预览或引擎解析能力。

## 授权和传输

项目目录接口 `GET /v1/project-files` 为可读文件增加 `revision`。带 `projectId`、相对 `path`、`revision` 和字节 `offset` 可分段读取，每次最多 256 KiB。总上限 32 MiB，超过 8 MiB 的项目文件或本地文件需要点击后才读取。原小文本接口保持兼容。

每段请求重新校验设备、项目绑定、目录身份和文件权限，沿打开的目录描述符逐层定位。过滤隐藏项、常见敏感文件名、软链接和多硬链接文件。读取前后比对文件身份、大小、时间和链接数，文件被替换或改写时丢弃未完成的副本并提示刷新。版本值用于检测变化，不能充当授权或内容摘要。已发送附件继续使用原有范围检查和 SHA-256 校验。文件名过滤无法识别所有机密，接入现有仓库前仍应逐个确认。

## 参考与验证

审查固定版本源码，未运行参考应用。主参考 OpenMausBot 的 `FilePreviewPanel.tsx` 和 `file-viewers/PdfViewer.tsx`，沿用同一入口按类型分派、按需加载 PDF 的体验。其通用预览器与宿主文件服务相连，BotMeld 的项目目录通过已授权 Server 读取，HTML 只给静态摘录。T3 Code 的 `packages/shared/src/filePreview.ts` 提供类型选择和大小限制的思路。Agentix 的 `FileViewer.swift` 与 `Web/fileview.js` 有利于切换表格与原文，原生 Quick Look 和本机绝对路径无法直接用于远程 Windows 工作栏。

`server/test/project-files.test.ts` 覆盖已配对读写边界、并发替换和链接。客户端 `test/file-types.test.ts` 覆盖文本与表格边界，`test/flows.e2e.ts` 使用 Electron 实际打开两页 PDF、表格、含脚本的 HTML 和本地 Markdown，核对下载字节及草稿未提前上传。
