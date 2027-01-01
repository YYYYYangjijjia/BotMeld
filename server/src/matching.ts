const aliases = [
  ['撤销', '恢复上一版', 'undo', 'revert'],
  ['上次那样', '老规矩', '原来的要求', '偏好', 'preference'],
  ['每次发', '结果出来', '盯着', '订阅', 'subscription', 'whenever'],
  ['复用', '重复使用', 'workflow', 'reusable'],
  ['主题', '深色', 'theme', '配色'],
  ['头像', '角色包', '形象', 'avatar'],
  ['小红书', 'xiaohongshu', 'rednote', 'xhs'],
  ['微博', 'weibo'],
  ['推特', 'twitter', '推文', 'tweet'],
  ['抖音', 'douyin'],
  ['论文', 'paper', 'manuscript'],
  ['审稿', '评审', '审阅', 'peer review', 'reviewer'],
  ['多模型', '多引擎', 'multi-engine'],
  ['独立', 'independent'],
  ['文献', 'literature', 'zotero'],
  ['情绪', '舆情', 'sentiment'],
  ['财经', 'finance', 'financial'],
  ['黄金', 'gold'],
  ['网盘', 'onedrive', '云盘'],
  ['代码仓库', 'github', 'repository'],
  ['天气', 'weather'],
  ['样本', 'sample'],
  ['发票', 'invoice'],
  ['日历', 'calendar'],
  ['浏览器', 'browser'],
];
const canonical = (s: string) => s.toLowerCase().replace(/[-_./]+/g, ' ');
export function matcher(raw: string) {
  const q = canonical(raw.slice(0, 1500));
  const groups = aliases.filter((group) => group.some((w) => q.includes(w)));
  const words = new Set(
    q
      .match(/[a-z0-9]{3,}/g)
      ?.filter(
        (x) =>
          ![
            'please',
            'this',
            'that',
            'your',
            'with',
            'what',
            'about',
            'the',
            'from',
            'can',
            'you',
            'how',
            'are',
            'for',
            'and',
            'using',
            'use',
          ].includes(x),
      ),
  );
  const pairs = new Set(
    q.match(/\p{Script=Han}(?=\p{Script=Han})/gu)?.length
      ? Array.from(q.matchAll(/(?=(\p{Script=Han}{2}))/gu))
          .map((m) => m[1]!)
          .filter(
            (w) =>
              ![
                '一下',
                '帮我',
                '看看',
                '最近',
                '我们',
                '之前',
                '可以',
                '怎么',
                '这个',
                '什么',
                '继续',
                '一个',
                '没有',
                '需要',
                '问题',
                '用户',
                '使用',
                '请问',
                '是否',
                '内容',
                '进行',
                '处理',
                '你好',
                '谢谢',
                '收到',
              ].includes(w),
          )
      : [],
  );
  return (s: string) => {
    const text = canonical(s);
    let score = 0;
    for (const group of groups) if (group.some((w) => text.includes(w))) score += 6;
    for (const word of words) if (text.includes(word)) score += word.length >= 5 ? 5 : 3;
    for (const pair of pairs) if (text.includes(pair)) score += 2;
    return score;
  };
}
