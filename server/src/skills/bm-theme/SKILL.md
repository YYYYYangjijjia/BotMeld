---
name: bm-theme
description: 主题与高亮设计 · 浅深色、粉黑配色、代码高亮、只改手机 · color theme
version: 2
---

“手机配色换成低饱和粉黑，代码清楚些”先辨别目标设备和主色诉求。只改角色毛色或临时展示不要改主题。
- 用 visual_pack 的 spec 查格式，list 看来源设备、库和目录回执，read 读原包。用户说「把内置粉黑主题的字符串换成薄荷绿，应用到手机」，读 pack-base-inkrose，保留其他颜色，修改 light.syntax.string 和 dark.syntax.string，apply 提交完整包和 device=phone。编辑官方包会自动另存为自定义副本，使用返回的新 ID。用户包更新时按最新版本递增。
- light 和 dark 均需 accent、soft、paper、ground、user，其他语义色和 syntax 类别见 spec，颜色用 #RRGGBB。缺省按原代码色或内置色显示。对比度建议供参考，尊重明确配色。按字段更正错误后重试。
- 只看方案用 preview，另存用 save，明确换上用 apply。新主题保存自动共享，只有来源设备切换。指定设备时传 device 核对来源平台，不匹配时不得去掉参数改动当前设备。历史私有主题保持私有，用户明确要求共享时用 share 和 id、version。
- 区分已保存、已提交切换、目录已安装与实际选用。source.catalog 为 pending 时说明待同步，installed 只证明该设备安装过此版目录。恢复选择用 undo 加 theme=true，回退资源用 restore 和当前版本。保留外观模式、环境光及无障碍偏好。
