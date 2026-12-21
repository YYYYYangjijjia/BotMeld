# 参与 BotMeld 开发

发布前请按[版本规范](docs/versioning.md)决定版本与发行范围，并执行 `node scripts/version.mjs`。

## 贡献授权

使用 BotMeld 遵循 [Sustainable Use License 1.0](LICENSE) 或单独签订的[商业协议](COMMERCIAL.md)。使用软件、提出问题或参与讨论无需签署 CLA。

向项目提交代码、文档、测试或素材时，请先阅读英文 [BotMeld CLA v1.0](CLA.md)。你保留自己贡献的版权，并授权项目权利人使用、修改、分发、再许可和以其他条款提供这些贡献，包括付费、闭源版本和托管服务。许可还涵盖协议限定的必要专利权利。请先确认你有权授权，包括在需要时获得雇主许可。第三方材料请列出来源、版本、许可和修改范围。

首次贡献时，请用自己的账号在包含该贡献的拉取请求（PR）下单独发表评论，原样写入以下声明。

> I have read and agree to the BotMeld Contributor License Agreement v1.0.

同一版本只需确认一次。后续 PR 可引用首次确认的评论。多人共同贡献时，每位贡献者须分别确认自己的贡献。请勿在评论中提交真实姓名、邮箱、签名图片或雇主文件。

维护者在合并前人工核对每位贡献者的账号、确认评论、时间和协议版本，留存对应的评论链接与所确认的 CLA 文件版本。PR 模板中的勾选仅用于提醒。缺少确认或第三方来源不明时，先核清再合并。更新 CLA 时对新贡献重新征得同意。

## 开发与测试

在 Linux 上使用 Node.js 24.15 或以上的 24.x 版本和 npm。Server 的进程检查还会用到 Python 3 标准库。从仓库根目录执行以下命令。

```sh
npm ci --prefix server
npm ci --prefix clients
npm run verify --prefix server
npm run verify --prefix clients
```

常规测试使用临时工作区和测试引擎。SSH 启动脚本测试使用模拟的 SSH 命令，需要 PowerShell。未安装 PowerShell 的本地环境会跳过这项检查。CI 要求该检查通过。

- 有图形界面时，使用 `npm run test:desktop --prefix clients` 检查桌面应用与本地服务的交互。真实模型测试会访问已登录账户并消耗额度，见[客户端测试](clients/README.md#本地开发和验证)。
- 浏览器原型独立于正式客户端。安装 Playwright 对应的 Chromium 后，使用 `NODE_PATH="$PWD/clients/node_modules" node prototype/verify-services.cjs` 检查服务样例与内嵌数据的一致性。更多场景见[原型说明](prototype/README.md)。
- 变更用户可见行为时，同步相应的测试和说明。涉及第三方代码或资源时记录[来源与许可](docs/third-party.md)。

## 提交前核对

1. 检查 `git status --short`、`git diff --cached --stat` 和暂存内容。使用 `git check-ignore -v` 检查本机文件的忽略规则。保持密钥、设备配置、数据库和实际工作区在源码树外。
2. 使用虚构的主机、文档和示例对话。打码后复核日志、图片和录屏。参见[安全与隐私](SECURITY.md)。
3. 安装 Gitleaks 后可对暂存文件快照执行下列检查。输出目录应设在仓库外，检查后移除本次临时副本。自动扫描无法识别所有个人信息，仍需人工复核。

```sh
snapshot=$(mktemp -d) || exit 1
git checkout-index --all --prefix="$snapshot/" || exit 1
gitleaks dir --redact "$snapshot"
```

分支与拉取请求仅运行检查。手动构建会上传 Windows 文件。打包前确认构建目录干净，再检查脚本、说明和编译后的应用资源。流程见 [Windows 发布](docs/windows-release.md)。
