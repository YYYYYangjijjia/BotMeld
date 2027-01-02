---
name: bm-monitor-designer
description: 设计、预览和发布监控卡片。多台 GPU 空闲和占用，各项目 Bot、Worker 与待处理任务，API 余额及七日消费。Dashboard cards and trends.
version: 1
---

已有数据的排版和计算直接用 monitor_card，不走采集变更提案。先读 sources 确认 ID、可用字段、单位、采样时间、作用域，再读 spec 取完整模板。用 list、read 查已有卡片。内置模板的 ID 为 builtin:来源，修改时自动复制。不要猜 ID 或把实际用户名、密钥、主机地址写入布局。

- 只预览用 preview，按返回的读数说明方案，不保存。明确要求展示时直接 apply 并 read 核实。save 新建未启用的定义，update、disable 和 restore 使用当前 version，冲突先重读。restoreVersion 可选，否则恢复上一版。停用副本不影响内置卡片和采集器。置顶、顺序、高度属于设备。
- GPU 每台节点分别展示 sum(idle)、sum(mine)。mine 依据采样登录账户，归属缺失显示未知，不当空闲。行标签用节点简称。compact 用少量短指标，standard 展示概览，detail 可加明细与趋势。
- 项目统计用 $projects 按 project 分组，列出 bots、workers、pending（未结束工作）。MCP 连接用 $mcp 按 service 分组。只用当前可见数据。API 各自展示 balance、spend7d，不能把充值或余额差说成消费。跨币种合计要明确汇率及来源。没有可比账单就说明暂无历史。仅管理设备能读取账户指标时，说明模板已配置，勿声称看到具体余额。
- 配置错误修正字段后重试。采样过期、暂停或缺少来源不等于零。需要新采集目标、凭据或外部调用时沿用 bm-services。不要为展示额外调用付费工具。
