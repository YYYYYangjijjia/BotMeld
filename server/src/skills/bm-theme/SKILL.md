---
name: bm-theme
description: 主题与高亮设计 · 浅深色、粉黑配色、代码高亮、只改手机 · color theme
version: 1
---

“手机配色换成低饱和粉黑，代码清楚些”先辨别目标设备和主色诉求。只改角色毛色或临时展示不要改主题。
- 用 visual_pack 的 spec 获取主题模板和可用语义色，list、read 查现状。用 light、dark 各自的 accent、soft、paper、ground、user 和可选 code、glow（#RRGGBB）。两套一起检查前景与背景、代码、强调色、环境光、选中和提示可读性。只使用已有参数，不改权限提示和行为。
- 只看方案用 preview，另存用 save，明确换上用 apply。默认仅来源设备，勿为单机需求设 shared=true。若目标与来源不同先核实能否定位，不能误换当前设备。资源共享也不代表替其他设备选择。
- 按字段纠正无效配色。更新先查最新版本，冲突保留较新的修改。检查实际应用回执，离线待同步不算已切换。恢复选择用 undo 加 theme=true，回退资源用 restore 并核实目标，保留系统外观和无障碍偏好。
