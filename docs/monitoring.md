# 服务器监控与左栏状态

Windows 工作台左下角默认置顶当前 BotMeld 服务器。一张卡对应一个目标。点击卡片看最近检查时间和详细指标。点「状态概览」切换置顶、折叠或查看其他目标。置顶和折叠偏好按服务器及配对设备保存在本机。移除图钉不会停止探测。设置 → 服务与状态，以及服务器与设备 → 服务连接，使用同一入口。

## 管理范围

- 当前版本的监控属于服务器全局。已配对的设备可以查看，只有管理设备可以更改目标设置。项目和单个 Bot 的设置不会改变这些连接。
- 默认主机卡统计 Linux 主机 CPU、可用内存及工作目录所在文件系统的可用空间。CPU 在约 240 毫秒内采样两次。内存来自内核的 `MemAvailable`，磁盘按当前进程能使用的空间计算。读数没有折算为容器配额。
- 已启用的外部目标由 Server 统一检查。主机默认每 15 秒采一次，连续一分钟无人查看且未启用提醒时暂停采样。每目标同时最多一次，合计最多四次。网络检查限时五秒。连续失败逐步延长检查间隔，最多为设置值的四倍。正常繁忙仅显示读数。
- 管理设备可开启「异常与恢复提醒」。同一目标连续失败只发一次提醒，恢复时更新同一条收件箱记录。采样不产生聊天消息。设备离线或采样失败时不显示旧数字。超过两倍采样间隔再加五秒也会标记过期。重新连接后以服务器读数为准。

## 服务可用性与余额

从 0.3.10 起，可将以下条目放进下方目标目录的 `targets`，每种服务最多一次。管理设备在「服务与状态」中启用检查，可选间隔为 5、15、60 分钟。每次检查最多 24 秒。普通网站仍使用 HTTPS 检查。服务检查不接受自定义地址、令牌或命令。

```json
[
  { "id": "social", "kind": "service", "provider": "tikhub", "name": "TikHub" },
  { "id": "files", "kind": "service", "provider": "onedrive", "name": "OneDrive" },
  { "id": "code", "kind": "service", "provider": "github", "name": "GitHub" },
  { "id": "voice", "kind": "service", "provider": "doubao", "name": "豆包语音" }
]
```

| 服务 | 检查方式与范围 |
| --- | --- |
| TikHub | 核验已启用的官方小红书、微博、Twitter MCP 工具目录。共用同一凭据时，通过[账户接口](https://docs.tikhub.io/186826050e0)读取余额与免费额度。多个凭据分开使用时不汇总余额。后台不执行计费搜索。 |
| OneDrive | 使用全局适配器 `stdio://onedrive` 已获授权的 `onedrive_status` 核对同步进程、云端可用空间及总容量。 |
| GitHub | 使用全局适配器 `stdio://github` 已获授权的 `get_me` 核对当前账号。单个仓库写权限需按实际操作判断。 |
| 豆包语音 | 使用 Server 的听写配置建立实时会话，收到创建确认即关闭。不提交音频或热词，用户开始听写时优先让出连接。 |

火山引擎账户余额可选。只在服务端私有环境配置具有 [QueryBalanceAcct](https://docs.volcengine.com/docs/billing-center/query-balance-acct-query-user-account-balance-information?lang=zh) 只读权限的 `BOTMELD_VOLC_BILLING_AK` 与 `BOTMELD_VOLC_BILLING_SK`。账单查询独立于语音 API Key，查询失败不改变听写可用性。语音资源包剩余时长请在[豆包语音控制台](https://docs.volcengine.com/docs/doubao-voice/console-guidance?lang=zh)查看。

服务检查只使用已开启的全局连接。面板同时参考每条连接最近 100 次调用中，24 小时内本次授权版本下每个工具的最新有效结果。权限拒绝、限流和上游异常等可触发「部分异常」，同一工具后续成功或记录到期后解除。参数错误、空数据在调用记录中单列。授权变更会作废缓存。管理设备可看额度和工具错误摘要，其他设备和模型只能看到服务状态。检查不会自动重放失败的操作。

Server 通过工作台的 `serviceMonitors` 声明支持，兼容客户端用 `GET /v1/monitors?services=1` 读取。旧客户端仍能查询主机、网站和 GPU。采样沿用现有监控与告警机制。实现主要参考 OpenMausBot 对认证和业务失败的区分，借鉴 T3 Code 按服务解析配额的做法，并补足仅靠 Agentix 式 MCP 错误标志无法识别的业务错误。

## 登记网站和 GPU

默认没有外部目标。管理员在工作区以外创建受保护的本地 JSON 文件，用环境变量 `BOTMELD_MONITORS_FILE` 指定绝对路径，并在下次启动 Server 时加载。仅使用真实路径、常规文件、服务运行账户或 root 所有、其他用户不可写，建议使用私有目录和 0600 权限。文件最多 32 KiB，外部目标最多 32 个，ID 唯一且 `host` 保留。配置错误时拒绝启动，不会退回到未经验证的探测目标。示例没有可用凭据。

```json
{
  "version": 1,
  "targets": [
    { "id": "docs", "name": "文档站", "kind": "https", "url": "https://example.com/" },
    { "id": "graphics", "name": "本机显卡", "kind": "gpu" },
    { "id": "compute", "name": "计算节点", "kind": "gpu", "snapshot": "/var/lib/example/gpu.json" }
  ]
}
```

1. 目录只登记目标。管理设备在「状态概览 → 添加监控」确认后才开始检查。网站限公开 IPv4、标准 HTTPS 端口、无用户信息、查询串或片段。每次检查验证域名解析结果，将连接固定到已验证的地址并按原域名校验证书。仅发 HEAD，不跟随跳转。HTTP 4xx 和 5xx 触发异常。该检查仅证明本次请求结果。
2. 不带 `snapshot` 的 GPU 目标只在本机以固定参数运行 `/usr/bin/nvidia-smi`。外部 GPU 目标由管理员自己的采集器在本机提供快照文件，要求与目录文件相同，建议原子替换。BotMeld 不会登录远端或启动远端任务。每个文件是一个 JSON 对象，含 `sampledAt`（UTC Unix 毫秒）和 `cards` 数组（1 至 32 张）。每卡填写 `name`、整数 `usedMiB` 和 `totalMiB`、百分比 `utilization`（未知时为 null）。失去快照只能说明无法读取，剩余显存不能证明有调度权限。
3. 查看者只能看到名称、网站主机名、采样来源及读数，不会拿到地址路径、采集文件或脚本。暂停或移除后丢弃在途结果。更改管理员目录中的目标定义后，启动时作废旧配置，需要再次确认。

## 通过聊天或描述添加

向全局 Bot 提出添加监控的要求。收到人类消息的轮次可用 `monitor_list` 按需获取目录，用 `monitor_propose` 对指定消息提出草案。三个受管引擎都可通过全局 Bot 新增已登记目标的监控、调整已有监控的间隔和提醒、暂停或恢复。即便只有自带服务器监控也可以修改。省略 `paused` 保留当前暂停状态。设置相同则无需提交，设置修订发生变化时旧草案失效。仅管理设备显示确认卡。可更改间隔和提醒后再确认。草案 24 小时后过期，确认前更正或撤回原文也会失效。确认之后撤回消息不会停用已生效的监控。

添加页接受已有目标的声明式配置，例如 `{"version":1,"kind":"https","target":"docs","interval":300,"notify":true}`。客户端按 Server 返回的间隔选项生成表单。手动设置和草案共用 `POST /v1/monitors`，按命令 ID 去重、按配置修订防止多端覆盖。`GET /v1/monitors` 返回当前目录、配置和最新读数。任意 URL、脚本、密钥和新协议都不能通过该接口安装。网盘 OAuth、任意新适配器、跨节点共享故障合并和项目级授权不在这套接口内。

## 参考与验证

- 采样优先参考 [T3 Code](https://github.com/pingdotgg/t3code/blob/3694fff9c1663f07c24b9a39008b327ee25e7eb9/apps/server/src/resourceTelemetry/HostResources.ts) 的主机统计和缓存。BotMeld 选用 Linux 自带接口，没有引入其完整遥测栈和容器统计。
- 目录参考 [OpenMausBot](https://github.com/milind-soni/OpenMausBot/blob/d072227a586d2ce6140fc6d6c854ca4887f58883/src/lib/app-catalog-cache.ts) 的共享目录。其自有服务检查不能覆盖任意站点和 GPU。
- [Agentix](https://github.com/wbopan/antigravity-swarm-app/blob/63970582260370faabed160addab04e1605b8139/swarmd/src/plugins.ts) 按节点和时间更新状态，便于总体比较。这里没有移植其运行器或动态脚本。设备显示偏好与共享数据分开也参考了 Matrix Rust SDK 的列表视图。
- 回归见 `server/test/monitors.test.ts` 和 `clients/test/flows.e2e.ts`。使用真实 Linux 资源、隔离 HTTP 服务、测试引擎及受控采样输入，不需要访问实际网站、远端服务器或个人账户。
