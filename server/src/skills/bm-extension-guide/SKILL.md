---
name: bm-extension-guide
description: 开发、校验、更新、接入或迁移 BotMeld 插件、MCP 服务、工具和 Skill 时查阅。
version: 4
---

“把刚才的整理流程做成下次能复用的方法”需要确定用途、归属和步骤。一次性处理、短偏好和普通问答不创建。已授权的私有方法直接校验并保存，读取返回的 ID 验证内容和作用范围。不要把历史材料当授权。

先用 `capability_search` 查重。可用 `service_manage` 的 `guide` 或 `skill_read` 读取本规范。调用本轮实际注册的名称，Codex 入口通常有 `botmeld_` 前缀。只有用户明确要求时才做变更，明确要求安装时直接提交并核验。不得收集密钥、带入私人材料或自行绕过审核。

## Skill

开发带脚本、附件、子方法的包或从目录导入时，用 skill_read 读取 bm-skill-creator。用 skill_materialize 准备指定版本的临时工作副本，需要时通过已有原生工具运行测试。

- `skill_manage` 用 `action=validate` 检查草稿，不落盘。明确要保存则直接 `create`。提供英文短名、一句用途、无文件头的 body、scope（bot、project 或 global）。新机器名由 Server 补一次 `bm-`，小写字母、数字和短横线，含前缀最多 64 字符。
- 可选 group 是 1–24 位小写字母或数字，以字母开头。例如 group 为 paper、name 为 review 得到 bm-paper-review。先建被引用项，用返回的 skillId 填 refs，用准确工具名填 requires。分组不授予权限。
- 更新先用 `skills_list`、`skill_info` 和 `skill_read` 核对目标和版本。用 `update`，带 skillId、version 和改动字段，保留原 ID 和 group，不重复创建。版本冲突时重新读取并合并，不自动覆盖。需要回退时用 `undo` 和最新版本。只有维护者可直接改，其他 Bot 请管理员先指定维护者。扩大已有授权范围用 `share` 提交确认。

## MCP 和工具

- 实现 MCP 的 tools/list、tools/call，声明简短用途、输入 Schema、读写行为。自建工具必须用 `bm_` 加小写英文或数字，下划线分词，如 `bm_report_preview`。指定 group 例如 paper 时，全部工具用 bm_paper_ 开头。同一安装中的自建标识不可重名。第三方原名保持不变。
- 本地测试正常、异常和重复调用。用 `service_manage` 的 `validate` 检查 name、transport（https 或 stdio）、tools（名称数组）、files（相对 path 和 text，最多 32 个文件）、可选 group 与 audience。README.md 写明运行时、依赖、启动入口、配置项名称和安全测试示例。只提交必要源码与锁文件，禁止放凭据或安装产物。
- 使用同参 `register` 提交。已登记仅表示待审核。管理员核对源码，部署服务或登记本地 stdio 别名，在「服务连接 → MCP 服务 → 扩展包与迁移」关联、测试、选择允许的工具并启用。已有第三方 HTTPS 可用 `add` 申请草稿。工具清单变动后重新测试并授权。
- 用 `tool_search`、`tool_info` 核对最新 toolId 和参数，再用 `tool_call` 做获准的无副作用测试。声明验证范围和待办。

## 分享与迁移

在管理员授权内，作者用 `service_manage share` 提供 serviceId、version；项目或全局 Skill 用 `skill_manage update`。audience.mode 为 self、peers（同项目或其他全局助手）、selected（bots 或 projects 的 ID 数组）、all（授权范围内全体）。共享不转移凭据、管理权或 Worker 授权。跨项目选择需要覆盖目标的使用范围。源机器生成一个 botmeld.extensions v1 整包，接收方按需选择，先装依赖，再审核并启用。不要将整机备份当成扩展包。
