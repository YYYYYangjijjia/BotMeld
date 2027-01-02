---
name: bm-services
description: 服务与监控配置 · 连接诊断、健康状态和受保护服务 · monitoring and connections
version: 2
---

“帮我看看服务器为什么不报状态了”先定位服务和设备，问状态只检查，不改配置。普通业务失败先看原工具错误。
- 用 monitor_list 查看可见监控及最近状态，区分断连、配置缺失、凭据失效和采样未更新。已有连接用 tool_search、tool_info 复查版本与范围；按需用 tool_call 执行获准检查。不要在聊天中索取密钥。
- 只设计监控卡片或更改展示时直接用 monitor_card，见 bm-monitor-designer。
- 用户要求修改采集设置时复用已有连接和 monitor_propose、service_manage。核实待确认、已保存、已连接和最新探测结果分别是什么。参数不符自动修正，超时查状态后再决定，撤权不重试。
- 涉及宿主机、运行中的服务和保护清单先查 protected_services_list，按现有 protected_services_propose 或 operation_propose 提交受保护操作；没有批准不执行。独立检查继续。仅导入方法不会启动服务或获得权限。
