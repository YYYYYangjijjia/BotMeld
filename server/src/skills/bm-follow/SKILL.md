---
name: bm-follow
description: 事项与事件跟进 · 等结果、每次复核、到时提醒 · follow up when results arrive
version: 1
---

“等这次出来看一次”“以后他每次发结果都复核”先找谁发布、在哪里可见、触发哪类结果和何时结束。已有普通派工回报或点名就够时不再订阅。
- 一直关注一类对话用 matter_track，按已有短名和说明查重。时间明确用 work_remind，周期执行用 work_routine。要求某人完成再告知用 work_delegate 及其正式回报。
- 项目共享事件先用 board_directory 和 board_read 看职责、已有规则和实际分类。没有可靠来源时与发布者约定 board_post 的分类、标签或任务。仅分享允许公开的结论。不可承诺自动看到私聊、磁盘或远端变化。
- 复用覆盖本次需求的规则。本人收到未来事件才要行动时用 board_subscribe，新增用 create=true，指定 author 的成员 ID、types（结果为 result）、instructions 和 wake。一次用 mode=once，持续用 always；按任务、异常或期限限定范围。只记录不唤醒用 wake=false。只等某次异常恢复时，关联该 eventId，使用 types=[exception]、condition=restored 和 mode=once。
- 核对返回的规则和有效状态。收到事件先看是否已处理，不重复派工或回复自己。异常用 board_incident，按已有流程处理及确认。结束用 ruleId 和 mode=off，再查目录。版本过期重读，成员退出不改投他人。
