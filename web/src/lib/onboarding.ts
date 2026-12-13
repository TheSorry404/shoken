export interface UseCaseOption {
  id: string;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
}

export const ROLE_PRESETS: Array<{ zh: string; en: string }> = [
  { zh: '后端 / 全栈工程师', en: 'Backend / Full-Stack Engineer' },
  { zh: 'AI / Agent 研发', en: 'AI / Agent Engineer' },
  { zh: '学术科研人员', en: 'Researcher / Scientist' },
  { zh: '产品与架构设计', en: 'Product & Architecture' },
  { zh: '数据分析师', en: 'Data Analyst' },
  { zh: '在校学生 / 学习者', en: 'Student / Learner' },
];

export const USE_CASE_OPTIONS: UseCaseOption[] = [
  {
    id: 'engineering',
    zh: '代码开发与故障排障',
    en: 'Engineering & Debugging',
    descZh: '定位代码问题、评审架构方案、核验配置文件',
    descEn: 'Debug code, review architecture, and verify configs',
  },
  {
    id: 'research',
    zh: '论文研读与科研实验',
    en: 'Research & Paper Analysis',
    descZh: '检索 arXiv、追踪多轮实验指标与审稿意见',
    descEn: 'Search arXiv, track experiments, and manage reviews',
  },
  {
    id: 'long_horizon',
    zh: '长程复杂任务规划',
    en: 'Long-Horizon Execution',
    descZh: '拆解阶段计划、外挂进度记录、跨上下文交接',
    descEn: 'Plan & execute multi-step milestones without context loss',
  },
  {
    id: 'knowledge',
    zh: '私有知识库问答',
    en: 'Knowledge Base & RAG',
    descZh: '导入本地文档与笔记，带精确引用溯源检索',
    descEn: 'Index local docs and retrieve grounded answers with citations',
  },
  {
    id: 'synthesis',
    zh: '多方案评审与决策',
    en: 'Multi-Perspective Review',
    descZh: '双盲多角度评估方案优劣，沉淀主线结论与避坑点',
    descEn: 'Double-blind evaluation with tiered findings and pitfalls',
  },
  {
    id: 'writing',
    zh: '技术文档与总结写作',
    en: 'Writing & Documentation',
    descZh: '撰写设计文档、周报、复盘报告与结构化摘要',
    descEn: 'Draft specs, summaries, and clear technical docs',
  },
];

export const INSTRUCT_TEMPLATES: Array<{
  id: string;
  zh: string;
  en: string;
  promptZh: string;
  promptEn: string;
}> = [
  {
    id: 'engineering',
    zh: '严谨工程风',
    en: 'Rigorous Engineering',
    promptZh: '回答先给结论再展开细节；涉及代码或配置变更时明确列出边界条件、回滚方式与验证步骤，不臆测未验证的事实。',
    promptEn: 'Lead with conclusions, state assumptions and edge cases explicitly, include verification steps, and never fabricate unverified facts.',
  },
  {
    id: 'research',
    zh: '学术批判风',
    en: 'Critical Research',
    promptZh: '保持审慎的学术态度，区分已验证证据与待验证假设，所有数值与结论尽量标注来源并指出潜在局限性。',
    promptEn: 'Maintain rigorous academic standards, separate verified findings from hypotheses, cite evidence, and highlight limitations.',
  },
  {
    id: 'concise',
    zh: '高效直给风',
    en: 'Concise & Direct',
    promptZh: '语言精炼直接，跳过寒暄和套话，优先使用清晰的要点与表格呈现核心信息。',
    promptEn: 'Be concise and direct. Skip filler, and prefer crisp bullet points or compact tables for dense information.',
  },
];
