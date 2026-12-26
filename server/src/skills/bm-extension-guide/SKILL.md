---
name: bm-extension-guide
description: 开发或接入 BotMeld 工具、MCP 服务和 Skill 时查看命名、授权和验证步骤。
---

先用 `capability_search` 查重，按当前会话实际注册的名称调用工具。Codex 下的 BotMeld 入口通常带 `botmeld_` 前缀。

## 保存工作方法

用户明确要求保存方法时，使用 `skill_manage`。传入短名称（如 `paper-review`）、一句用途和不含文件头的正文。新建时 Server 给 Bot 编写的 Skill 目录和文件头统一加一次 `bm-`，完整名称最多 64 个小写字母、数字和短横线。用返回的 skillId 和版本号更新已有方法，保留既有引用。按需要声明工具依赖，默认选择最小可见范围。通过 `skill_read` 核对内容。

## 开发可执行工具

在获准的工作区实现 MCP 的 `tools/list` 和 `tools/call`。新写的工具用 `bm_领域_动作` 的英文小写形式，如 `bm_report_preview`。保留第三方和已部署工具的原名，避开 `tool_search` 等引擎保留名。提供简短用途、参数 JSON Schema 和准确的读写说明。先本地测试有效输入、错误参数和重复调用，写入操作应避免重复执行。

用户明确要求接入时，可用 `service_manage` 申请 HTTPS 服务草稿。本地 stdio 程序由管理员登记。管理员在「服务连接 → MCP 服务」配置凭据、测试连接、按需授权并启用。已有服务增加或修改工具后重新测试连接，核对权限。禁止在聊天中收集密钥或自动运行未审核代码。

用 `tool_search` 查找工具，再用 `tool_info` 检查完整 toolId 和参数。仅在授权范围内用 `tool_call` 验证安全样例。说明已验证的步骤和仍需授权的部分。保存 Skill 或写完文件本身不会安装服务。
