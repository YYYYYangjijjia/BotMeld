# 创建、导入和运行 Skill

可以对 Bot 说「把刚才的实验核对流程整理成大家都能复用的方法，带一个小样本跑一下」。让另一个项目里的 Bot 说出检查步骤、读取样本并复测，就能分别验证可见范围和执行结果。只想先看方案时说「先看看，暂时不要保存」。

[扩展开发入口](../server/src/skills/bm-extension-guide/SKILL.md)指向[创作指南](../server/src/skills/bm-skill-creator/SKILL.md)。一次性问答通常无需新建方法。偏好和固定要求用记忆、工作约定。需要连接外部服务时先查已有工具。Skill 适合重复使用、可以核对输入和输出的流程。

## 可运行样例

目录采用 [Agent Skills 格式](https://agentskills.io/specification)，可参考 [Codex Skill 文档](https://developers.openai.com/codex/skills/)。最简单的包只需要一个大写的 `lab-check/SKILL.md`。

```markdown
---
name: lab-check
description: >-
  Compare values
  before reporting.
compatibility: Python 3
metadata:
  author: Test
---
Read subskills/analysis/SKILL.md and run scripts/validate.py from the package root.
```

在 `lab-check/assets/expected.txt` 中写入 `41`，在 `lab-check/scripts/validate.py` 中写入以下脚本。

```python
from pathlib import Path
print(int(Path('assets/expected.txt').read_text()) + 1)
```

在 `lab-check/subskills/analysis/SKILL.md` 中定义子方法。

```markdown
---
name: analysis
description: Check the sample.
---
Compare the script output to 42. Report a mismatch.
```

从包根目录执行 `python3 -B scripts/validate.py` 应输出 `42`。把样本改为 `43`，输出应变为 `44`，这时应报告和对照值不同。[回归用例](../server/test/skill-files.test.ts)还覆盖 Node.js 和 Shell 脚本、版本并存、回退和隔离。

## 在客户端定制内置方法

打开「设置 → Skill 库」，将来源筛选为「内置」。选择方法，点击「定制副本」，调整名称、作用范围和正文，然后点击「保存副本」。取消来源筛选即可查看新方法。再次更新请打开副本，官方方法仍保留原文。

## 读写与运行

1. 先用 `capability_search` 或 `skills_list` 查重。用 `skill_info` 核对 ID、版本、依赖和文件路径，用 `skill_read` 按需读主入口、子项及具体文件。当前会话内即可查到已发布版本。
2. 传给 `skill_manage` 的输入可用下方任一种。预览用 `validate`，只校验，不建立记录。明确要求保存时可直接 `create`。Server 校验整个包并写入后才发布新版本。普通 Bot 可以直接维护自己负责的方法，无需单独调用模型核验。
3. 需要实际执行时用 `skill_materialize` 传 `skillId` 和期望的当前 `version`，在返回的临时 `path` 内按原生引擎已有授权运行。输出写到自己的工作区。安装和读取均不启动脚本、安装依赖或赋予权限。解释器需要在执行环境中可用。工作副本位于受管工作区，不写进用户链接仓库或原生引擎的全局目录。
4. `update` 携带 ID 和版本。提供 `files` 会完整替换附件，局部更新用 `upsertFiles` 和 `removeFiles`。仅启停时传 `enabled`。冲突先读最新版本再合并。回退用 `undo` 携带当前版本，回退会生成新版本。修改内置方法自动生成自定义副本，官方原件保留。
5. 已准备好的旧版本副本可供同一轮继续执行。更新后按新版本准备另一副本。停用、撤权或结束当前轮次后停止提供访问，回收能核实内容和归属的副本。被改写的文件或新增输出会保留供检查。重启时按数据库记录复核和清理中断留下的副本。

| 输入形式 | 字段 |
|---|---|
| 简单方法 | `name`、`description`、`body`，正文不带 YAML 文件头。可选 `files`，每项为相对 `path` 和 UTF-8 `text` |
| 工作区目录 | 例如 `{"action":"create","scope":"project","directory":"lab-check"}`。目录名和入口的 name 应一致 |
| 完整清单 | `files` 包含大写 `SKILL.md` 与全部附件。和目录导入一样，无需另传正文 |

## 格式与范围

- 机器名由 Server 补一次 `bm-`，可含分组，合计最多 64 字符。名称使用小写英文字母、数字及分隔用的单个短横线。描述最多 1024 字符，正文最多 32000 字符。保留 license、compatibility 和字符串 metadata。文件中的工具声明不能授予权限。
- 入口之外可含 `scripts`、`assets`、`references` 和一层 `subskills/<名称>/SKILL.md`。子项可有自己的脚本、模板、参考资料，也可复用根目录文件，跟随主包安装、迁移、回退和移除，无独立全局条目。支持根目录 README、LICENSE、requirements.txt、package.json 及 agents/openai.yaml。
- 附件最多 64 份，每份最多 96000 字节，总计最多 256 KiB。相对路径最多 8 段、180 字符。测试包包含脚本、样本、子项及十余份参考资料，超过早期 12 个附件的限制。只提交普通 UTF-8 文本，移除密钥、链接、缓存和依赖安装目录。大型样本放工作区，在正文说明读取方式。
- `scope` 使用 bot、project 或 global。范围和归属分开，全局可见的自定义包仍是用户资源。默认 Bot 专长可由同范围同事发现和委派，私密内容指定 `visibility=private`。Worker 沿用当前任务授权。个人、项目及全局范围的细节见[能力发现](capability-discovery.md)。
- 跨包引用用 `refs` 填独立方法 ID。先保存被引用项，引用不转授权。循环和缺失依赖会报告错误。必需外部工具名放入 `requires`，解释器要求写到 compatibility 或正文。旧版[扩展迁移包](extension-packages.md)中官方引用加 `builtin:` 前缀，自定义引用用机器名。导入不继承权限。

## 自然语言验收

确认允许使用已登录的订阅额度后，在受管工作树运行。下例先创建一个已有的 Codex 项目会话，再让 Antigravity 日常助手保存全局方法。两个参数依次指定作者和项目阅读者。可将作者改为 codex，在一个引擎里验证完整流程。

```sh
node scripts/build-run.mjs check server -- node server/scripts/natural-skills.ts --live antigravity codex
```

验收只用合成分数和隔离实例，不依赖真实 Bot、账号资料或项目文件。脚本核对包内脚本、参考资料、子项、已打开的会话、原生执行退出码和输出、更新版本以及回退前后的内容摘要。Codex 负责实际计算，至少让一端使用它。其他引擎在只读环境下验证其获准的创建、回读、应用或更新操作。受管检查目录下的 natural-skills.json 只记录阶段、工具类别、粗粒度结果和耗时。引擎不可用、出现提问、执行失败或结果不符均不计通过。
