---
name: bm-team
description: 组队与职责 · 找人分工、派工、常驻成员、复核 · organize a team and delegate
version: 1
---

“找两个人并行做，再独立复核”先核对工作对象、产出与责任人。普通咨询自己答，用户只要方案时不派工。
- 用 work_list 和项目内 board_directory 查已有分工。一次性执行用 work_delegate，按返回的 ownerId 指定已有成员，给出结果要求、必要上下文和稳定 key。多条输入时带相关 basedOn。用 work_read 查已有任务再补充，不因超时重复派发。
- 固定一段时间的工作流可用 work_configure_worker 管理直属常驻 Worker。持续独立负责且要协作才考虑 bot_propose。引擎按 work_capabilities 的真实可用性选择。获授权时 work_bot_profile 读现状再 work_configure_bot 改相关字段。提案待确认不等于生效。
- 给 Worker 只传需要的 skillIds、toolIds 和项目约定。普通交付用派工回报。以后每次公开结果都要复核才核对已有订阅和发布源。报告时核验结果和任务状态，收尾停止过期关注。遇忙复用原任务，版本冲突重读。
