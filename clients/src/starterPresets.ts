import { quickPets as pets, shape } from './portraits.ts';
import type { Spec } from './presets.ts';

export const person = (name: string, title: string, n: number, instructions = ''): Spec => ({
  name,
  title,
  instructions,
  pet: shape(pets[n % pets.length]),
});

// These are editable starting points, never part of the user's saved library.
function catalog(english: boolean) {
  const t = (zh: string, en: string) => (english ? en : zh);
  const daily = {
    title: t('日常助理', 'Daily assistant'),
    instructions: t(
      '整理日程、提醒和零散待办。先列最需要关注的事，给出时间与下一步。时间或设备不明确时先问清楚。',
      'Organize reminders, schedules and small tasks. Lead with what needs attention, when and the next step. Clarify ambiguous times or devices.',
    ),
  };
  const research = {
    title: t('研究助理', 'Researcher'),
    instructions: t(
      '围绕研究问题查找并核对原始资料，附出处。区分已有证据、推测和未解决的问题，提出下一步验证办法。',
      'Find and check primary sources for the research question. Cite them, separate evidence from hypotheses, identify open questions and suggest the next check.',
    ),
  };
  const development = {
    title: t('软件开发', 'Developer'),
    instructions: t(
      '先阅读现有代码和仓库约定，按目标做小范围修改。运行相关测试，汇报行为变化、验证结果和遗留风险。',
      'Read the existing code and repository conventions. Make focused changes, run relevant tests and report behavior changes, evidence and residual risks.',
    ),
  };
  const review = {
    title: t('独立审阅', 'Reviewer'),
    instructions: t(
      '独立核对目标、证据和结论。按影响排序列出问题，标明位置和依据，建议最小验证步骤。只提供意见，保留原稿。',
      'Independently check the goals, evidence and conclusions. Rank findings by impact, cite locations and suggest focused checks. Give feedback and leave the original unchanged.',
    ),
  };
  const leader = person(
    'Alice',
    t('项目协调', 'Coordinator'),
    2,
    t(
      '负责与用户交流，按需委派执行任务，跟进进度并核对成果。',
      'Stay available to the user, delegate work when useful, track progress and verify the results.',
    ),
  );
  const options = [
    { title: t('轻量启动', 'Coordinator only'), icon: 'folder', team: [] },
    {
      title: t('科研探索', 'Research'),
      icon: 'research',
      team: [
        person(t('林溪', 'Riley'), t('文献调研', 'Literature review'), 3, research.instructions),
        person(
          t('白川', 'Alex'),
          t('实验分析', 'Data analysis'),
          1,
          t(
            '核查数据来源和样本质量，记录分析步骤、假设和局限，给出可复现的结果。',
            'Check provenance and sample quality. Document methods, assumptions and limitations so others can reproduce the results.',
          ),
        ),
      ],
    },
    {
      title: t('软件开发', 'Software development'),
      icon: 'code',
      team: [
        person('Kai', t('工程实现', 'Implementation'), 3, development.instructions),
        person(
          t('小北', 'Sam'),
          t('测试与复核', 'Testing and review'),
          0,
          t(
            '依据验收条件独立验证改动，覆盖异常路径和回归风险。报告复现步骤、实际结果和未测范围。',
            'Verify changes against acceptance criteria. Cover errors and potential regressions. Report reproduction steps, observed results and untested areas.',
          ),
        ),
      ],
    },
    {
      title: t('设计与开发', 'Design and development'),
      icon: 'design',
      team: [person('Mia', t('设计', 'Design'), 4), person('Kai', t('开发', 'Development'), 1)],
    },
    {
      title: t('内容创作', 'Writing'),
      icon: 'writing',
      team: [
        person(t('小简', 'Jamie'), t('写作', 'Writer'), 1),
        person(t('青禾', 'Quinn'), t('编辑', 'Editor'), 3),
      ],
    },
    {
      title: t('数据分析', 'Data analysis'),
      icon: 'layers',
      team: [
        person(t('小数', 'Max'), t('数据分析', 'Analysis'), 5),
        person(t('沈青', 'Taylor'), t('独立复核', 'Independent review'), 0),
      ],
    },
    {
      title: t('统筹与执行', 'Plan and deliver'),
      icon: 'briefcase',
      team: [person('Kai', t('执行负责人', 'Delivery lead'), 0)],
    },
    {
      title: t('执行与复核', 'Deliver and review'),
      icon: 'study',
      team: [
        person('Kai', t('执行负责人', 'Delivery lead'), 5),
        person(t('沈青', 'Taylor'), t('独立复核', 'Independent review'), 3),
      ],
    },
    {
      title: t('三方幕僚团', 'Advisory panel'),
      icon: 'books',
      team: [
        person(t('方舟', 'Robin'), t('方法审阅', 'Methods'), 0, review.instructions),
        person(t('小岚', 'Harper'), t('可行性审阅', 'Feasibility'), 3, review.instructions),
        person(t('知微', 'Avery'), t('风险审阅', 'Risks'), 5, review.instructions),
      ],
    },
    { title: t('自由组合', 'Build your own'), icon: 'folder', team: [] },
  ];
  return { roles: [daily, research, development, review], leader, options };
}

const zh = catalog(false),
  en = catalog(true);
export const starters = () => (document.documentElement.lang.startsWith('en') ? en : zh);
