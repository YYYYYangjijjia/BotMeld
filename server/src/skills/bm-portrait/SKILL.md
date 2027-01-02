---
name: bm-portrait
description: 角色包创作 · 设计头像、形象、配饰及配套 Worker · design an avatar
version: 2
---

“设计一套戴眼镜的小熊，做好直接换上”先判断现有外形是否足够。只换色或配饰用 bot_appearance 查现有选项并用 work_configure_bot 修改授权目标。本人也可直接用 visual_pack apply 传 pet。只问建议不写入。
- 新造型用 visual_pack 的 spec 读取模板、格式、锚点、目标和现有 ID，按 list、read 查重。只需目标和视觉特征。用静态图层完成可编辑的 Bot 和配套 Worker，覆盖休息、工作、询问、暂停和完成或已有回退。参考图仅供造型参考。
- “先看两版”给两个不同 pack- 开头的 id，各调用 preview 并说明区别，不应用。继续微调时读原方案只改相应图层。校验失败按字段修正。检查大小头像、两种背景、配饰和 Worker。以发行包为基础时，提交修改后的完整包会自动另存副本，使用返回的新 ID 继续编辑。
- 明确要求直接换就用 apply 提交 pack，保留现有跟随关系。单纯留存才用 save。已存用 id，更新按最新 version 递增，冲突重新读取。分清保存、已应用和其他设备待同步。换回上次穿戴用 undo，回退资源版本用 id 和 version 调 restore 并核对当前配置，仍被引用的资源先处理引用。
