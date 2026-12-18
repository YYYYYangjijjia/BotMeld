// Pure data contract for the prototype and a future server. Never takes runtime permissions from a template.
const TeamPlan = (() => {
  const relations = ['向其汇报', '与其协作', '为其审阅', '交付给'];
  const unassigned = (m) => m.preset === 'unassigned';
  function validateIdentity(m) {
    if (!m.name.trim()) throw Error('请填写成员名字。');
    if (unassigned(m)) {
      if (!m.parent || m.advisory || m.role || m.specialty || m.prompt)
        throw Error('待分工成员需有协作对象，暂不设置角色和职责。');
    } else if (!m.role.trim() || !m.prompt.trim() || !m.specialty.trim()) {
      throw Error('请补全身份、联系场景和职责，或选择「待分工」。');
    }
  }
  function validate(team, catalog) {
    if (team.version !== 1 || !Array.isArray(team.members) || !team.members.length)
      throw Error('团队至少需要一位统筹者。');
    const names = new Set(),
      ids = new Map();
    for (const m of team.members) {
      if (typeof m.id !== 'string' || !/^m[0-9]+$/.test(m.id) || ids.has(m.id))
        throw Error('成员编号重复或无效。');
      ids.set(m.id, m);
      if (typeof m.specialty !== 'string' || typeof m.advisory !== 'boolean' || typeof m.preset !== 'string')
        throw Error('无效的成员配置。');
      if (m.advisory && (!m.parent || team.members.some((c) => c.parent === m.id)))
        throw Error('评议成员不负责统筹或带领下属。');
      for (const key of [
        'name',
        'role',
        'prompt',
        'extra',
        'contract',
        'relation',
        'parent',
        'engine',
        'model',
        'effort',
      ]) {
        if (typeof m[key] !== 'string') throw Error('缺少成员字段 ' + key);
      }
      for (const field of ['presetTitle','suggestedSkills']) {
        if (m[field] != null && typeof m[field] !== 'string') throw Error('角色预设信息无效。');
      }
      validateIdentity(m);
      const name = m.name.trim().toLowerCase();
      if (names.has(name)) throw Error('成员重名，请修改「' + m.name + '」。');
      names.add(name);
      if (!Object.hasOwn(catalog, m.engine) || !catalog[m.engine].includes(m.model))
        throw Error(m.name + ' 的引擎或模型不可用。');
    }
    if (team.members.filter((m) => !m.parent).length !== 1) throw Error('团队需要且只能有一位统筹者。');
    for (const m of team.members) {
      const visited = new Set();
      let node = m;
      while (node.parent) {
        if (visited.has(node.id)) throw Error('成员关系形成了循环。');
        visited.add(node.id);
        if (!ids.has(node.parent) || !relations.includes(node.relation))
          throw Error('请检查 ' + node.name + ' 的协作关系。');
        node = ids.get(node.parent);
        if (unassigned(node)) throw Error('请先为「' + node.name + '」分配职责，再让其他成员与其协作。');
      }
    }
  }
  function instructions(m, context, parent) {
    return [
      context.name && '项目 · ' + context.name,
      context.path && '工作目录 · ' + context.path,
      '你的名字是 ' + m.name + (unassigned(m) ? '，待分工。可以交流，分配职责后再接任务。' : '，身份是' + m.role + '。'),
      context.name && !m.parent && '你负责统筹项目，与用户沟通、分工并验收成果。',
      parent && '协作对象 · ' + parent.name + '（' + parent.role + '） · ' + m.relation,
      m.advisory && '仅提供评议，不得执行、写入或审批。',
      context.name && !m.advisory && !unassigned(m) &&
        '可在职责内自主协作。派工时简述理由，用 based_on 列出直接依据的消息编号。自主发现的问题可留空。收到更正先核对影响，遵守用户的暂停和改动。',
      m.prompt && '职责\n' + m.prompt,
      m.suggestedSkills && '推荐 Skills（仅限已授权） · ' + m.suggestedSkills,
      m.contract && '交接约定\n' + m.contract,
      m.extra && '用户补充\n' + m.extra,
      context.name &&
        '需要协作或增员时，先用 agents(关键词) 查询本项目成员，优先复用。查询结果仅供参考，派工前核对权限和状态。',
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  function resolve(team, context, catalog) {
    validate(team, catalog);
    const members = new Map(team.members.map((m) => [m.id, m]));
    return team.members.map((m) => ({
      id: m.id,
      specialty: m.specialty || m.role,
      advisory: m.advisory === true,
      preset: m.preset,
      presetTitle: m.presetTitle || '',
      suggestedSkills: m.suggestedSkills || '',
      parent: m.parent,
      relation: m.parent ? m.relation : '',
      lead: !m.parent,
      name: m.name.trim(),
      role: m.role.trim(),
      prompt: m.prompt,
      contract: m.contract,
      extra: m.extra,
      engine: m.engine,
      model: m.model,
      effort: m.effort,
      instructions: instructions(m, context, members.get(m.parent)),
    }));
  }
  return { relations, unassigned, validateIdentity, validate, instructions, resolve };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TeamPlan;
