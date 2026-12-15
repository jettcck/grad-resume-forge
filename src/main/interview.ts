'use strict';

// ============================================================
//  面试准备（全本地、零模型）
//  1) 自我介绍生成：直接从档案确定性拼稿（不编造任何你没写过的数字）
//  2) 高频问题：按方向给题 + 考察点 + 回答框架 + 自动指向你自己的素材
//  3) 网申开放题模板 / 反问清单
// ============================================================

import * as engine from './resume-engine';
import { ROLE_SKILLS } from './lexicon';
import {
  GENERAL_QUESTIONS, DOMAIN_QUESTIONS, OPEN_QUESTION_TEMPLATES, QUESTIONS_TO_ASK
} from './interview-bank';
import type { InterviewQuestion, OpenTemplate } from './interview-bank';
import type { Profile, Domain } from './types';

export interface IntroPart { label: string; text: string }
export interface SelfIntroResult {
  /** 30 秒（约 130 字）或 60 秒（约 280 字） */
  seconds: number;
  text: string;
  parts: IntroPart[];
  /** 供用户核对的取材来源（用的是哪条经历） */
  sources: string[];
}

interface Story {
  kind: '实习' | '项目';
  name: string;
  role: string;
  bullet: string;
  score: number;
  hasMetric: boolean;
}

// 从档案里挑出「与目标岗位方向最相关、且有量化」，最适合当面试素材的经历
function pickStories(profile: Partial<Profile>, domain: Domain, targetRole: string): Story[] {
  const roleSkills = ROLE_SKILLS[domain] || ROLE_SKILLS.general;
  const hitCount = (text: string): number => {
    const lower = text.toLowerCase();
    let n = 0;
    roleSkills.forEach((entry) => {
      if (entry.split('|').some((a) => engine.aliasMatcher(a)(lower))) n++;
    });
    return n;
  };
  const jdHit = (text: string): number => {
    if (!targetRole) return 0;
    const lower = text.toLowerCase();
    // 目标岗位名本身命中的技能，权重更高
    return engine.matchJd({ summary: text, skills: [], projects: [], internships: [] }, targetRole).hit.length;
  };

  const stories: Story[] = [];
  const push = (kind: '实习' | '项目', it: { name?: string; role?: string; tech?: string; description?: string }) => {
    if (!it || !engine._clean(it.name)) return;
    const lines = engine._splitLines(it.description || '').map((l) => engine.rewriteBullet(l, domain, 0)).filter(Boolean);
    if (!lines.length) return;
    const pool = [it.name, it.role, it.tech].filter(Boolean).join(' ') + ' ' + lines.join(' ');
    // 优先选带量化的条目：面试说结果最有说服力
    const withMetric = lines.filter((l) => engine.hasMetric(l));
    const bullet = (withMetric.length ? withMetric : lines)[0]!;
    stories.push({
      kind,
      name: engine._clean(it.name),
      role: engine._clean(it.role || ''),
      bullet,
      score: hitCount(pool) * 2 + jdHit(pool) + (withMetric.length ? 3 : 0),
      hasMetric: engine.hasMetric(bullet)
    });
  };
  (profile.internships || []).forEach((it) => push('实习', it as never));
  (profile.projects || []).forEach((it) => push('项目', it as never));
  return stories.sort((a, b) => b.score - a.score);
}

// 从用户技能里挑出与目标方向最相关的几项（没有就按原顺序取前几项）
function pickSkills(profile: Partial<Profile>, domain: Domain, limit: number): string[] {
  const raw = engine._clean(profile.skills || '').split(/[,，、;；\n]/).map((s) => s.trim()).filter(Boolean);
  if (!raw.length) return [];
  const roleSkills = ROLE_SKILLS[domain] || ROLE_SKILLS.general;
  const rel = (s: string): number => {
    const lower = s.toLowerCase();
    let n = 0;
    roleSkills.forEach((entry) => { if (entry.split('|').some((a) => engine.aliasMatcher(a)(lower))) n++; });
    return n;
  };
  return raw
    .map((s, i) => ({ s, w: rel(s), i }))
    .sort((a, b) => (b.w - a.w) || (a.i - b.i))
    .slice(0, limit)
    .map((x) => x.s);
}

// 中英混排的连接词处理：只在需要时加空格，避免「包括Excel」或「普通话 和 PPT」这类别扭
const startsLatin = (s: string): boolean => /^[A-Za-z0-9]/.test(s);
const endsLatin = (s: string): boolean => /[A-Za-z0-9)\]]$/.test(s);

function joinList(items: string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0]!;
  const head = items.slice(0, -1).join('、');
  const last = items[items.length - 1]!;
  const sep = (endsLatin(head) || startsLatin(last)) ? ' 和 ' : '和';
  return head + sep + last;
}

// ---------------- 自我介绍生成 ----------------
// 原则：只用档案里真实存在的信息，绝不编造数字或经历；数字原样保留
export function buildSelfIntro(profile: Partial<Profile>, opts?: { seconds?: number; company?: string }): SelfIntroResult {
  const p = profile || {};
  const seconds = opts && opts.seconds === 60 ? 60 : 30;
  const targetRole = engine._clean(p.targetRole);
  const domain = engine.detectDomain(targetRole + ' ' + (p.skills || '') + ' ' + (p.summary || ''));
  const stories = pickStories(p, domain, targetRole);
  const parts: IntroPart[] = [];
  const sources: string[] = [];

  // 1) 开场：姓名 + 学校专业 + 应聘岗位
  const edu = (p.education || [])[0] as { school?: string; major?: string; degree?: string } | undefined;
  const school = engine._clean(edu && edu.school);
  const major = engine._clean(edu && edu.major);
  const name = engine._clean(p.name);
  const openingBits: string[] = [];
  if (name) openingBits.push('我是' + name);
  if (school || major) {
    const who = [school, major].filter(Boolean).join('');
    // 学校名常已含「大学/学院」，专业直接跟随，避免「XX学院专业」这类别扭拼接
    openingBits.push((school ? '就读于' + school : '') + (major ? (school ? '，' : '就读于') + major + '专业' : ''));
  }
  const opening = openingBits.join('，') + (targetRole ? '，应聘' + targetRole + '。' : '。');
  parts.push({ label: '开场', text: opening });

  // 2) 经历：优先最相关且含量化
  // 项目/公司名用「」括起来——名字末尾常是英文（…Forge），直接接中文会读不断句
  const story = stories[0];
  if (story) {
    const where = story.kind === '实习' ? '实习期间' : '在校期间';
    const tail = story.role
      ? '在「' + story.name + '」担任' + story.role + '，' + story.bullet + '。'
      : '做了「' + story.name + '」这个项目，' + story.bullet + '。';
    parts.push({ label: '核心经历', text: where + '我' + tail });
    sources.push(story.kind + '：' + story.name + '（' + story.bullet + '）');
  }

  // 3) 60 秒版再加一段经历
  if (seconds === 60 && stories[1]) {
    const s2 = stories[1];
    parts.push({
      label: '补充经历',
      text: '另外在「' + s2.name + '」里，我' + (s2.role ? '担任' + s2.role + '，' : '') + s2.bullet + '。'
    });
    sources.push(s2.kind + '：' + s2.name + '（' + s2.bullet + '）');
  }

  // 3b) 60 秒版：补一句学习基础（GPA / 主修课程，都是档案里的真实信息）
  if (seconds === 60 && edu) {
    const gpa = engine._clean((edu as { gpa?: string }).gpa);
    const courses = engine._clean((edu as { courses?: string }).courses);
    const bits: string[] = [];
    if (gpa) bits.push('GPA ' + gpa);
    if (courses) bits.push('主修' + courses);
    if (bits.length) parts.push({ label: '学习基础', text: bits.join('，') + '。' });
  }

  // 4) 技能：用「技能包括」而不是「主要用」——证书类（教师资格证/CPA）跟「用」搭配不通
  const skills = pickSkills(p, domain, seconds === 60 ? 4 : 3);
  if (skills.length) {
    const sep = startsLatin(skills[0]!) ? ' ' : '';
    parts.push({ label: '能力', text: '技能方面包括' + sep + joinList(skills) + '。' });
  }

  // 5) 收尾
  const company = engine._clean(opts && opts.company);
  const closing = company
    ? '我希望能在' + company + '把这个方向做深，也相信前面的经历能让我快速上手。'
    : '我希望能在' + (targetRole ? '「' + targetRole + '」这个方向' : '这个方向') + '上做深，也相信前面的经历能让我快速上手。';
  parts.push({ label: '收尾', text: closing });

  const text = parts.map((x) => x.text).join('');
  return { seconds, text, parts, sources };
}

// ---------------- 面试题（带素材指向） ----------------
export interface PreparedQuestion extends InterviewQuestion {
  /** 建议用自己档案里的哪条素材来答（若有） */
  material?: string;
}

export interface InterviewPrepResult {
  domain: Domain;
  targetRole: string;
  intro30: SelfIntroResult;
  intro60: SelfIntroResult;
  general: PreparedQuestion[];
  domainSpecific: PreparedQuestion[];
  openTemplates: readonly OpenTemplate[];
  askBack: readonly string[];
  /** 素材清单（供用户核对） */
  sources: string[];
}

export function prepareInterview(profile: Partial<Profile>, opts?: { company?: string }): InterviewPrepResult {
  const p = profile || {};
  const targetRole = engine._clean(p.targetRole);
  const domain = engine.detectDomain(targetRole + ' ' + (p.skills || '') + ' ' + (p.summary || ''));
  const stories = pickStories(p, domain, targetRole);
  const best = stories[0];

  const intro30 = buildSelfIntro(p, { seconds: 30, company: opts && opts.company });
  const intro60 = buildSelfIntro(p, { seconds: 60, company: opts && opts.company });

  const attach = (list: readonly InterviewQuestion[]): PreparedQuestion[] =>
    list.map((q) => {
      // 只有「讲自己经历」类的问题才自动指向素材，避免答非所问
      if (q.useOwnStory && best) {
        return { ...q, material: best.kind + '「' + best.name + '」——' + best.bullet };
      }
      return { ...q };
    });

  return {
    domain,
    targetRole,
    intro30,
    intro60,
    general: attach(GENERAL_QUESTIONS),
    domainSpecific: attach(DOMAIN_QUESTIONS[domain] || DOMAIN_QUESTIONS.general),
    openTemplates: OPEN_QUESTION_TEMPLATES,
    askBack: QUESTIONS_TO_ASK,
    sources: Array.from(new Set([...intro60.sources, ...(best ? [best.kind + '：' + best.name] : [])]))
  };
}

// ============================================================
//  多轮有状态模拟面试官 Agent（项目深挖 → JD 薄弱点追问 → STAR 评分 → 复盘报告）
// ============================================================
export type MockStage = 'project_deep_dive' | 'jd_probe' | 'behavioral';

export interface MockQuestion {
  round: number;
  stage: MockStage;
  question: string;
  focus: string;
  keywords: string[];
  source?: string;
}

export interface MockRubricScore {
  starStructure: number;
  quantification: number;
  relevance: number;
  clarity: number;
  total: number;
}

export interface MockInterviewTurn {
  round: number;
  stage: MockStage;
  question: string;
  answer: string;
  score: MockRubricScore;
  strengths: string[];
  improvements: string[];
  followUpHint: string;
}

export interface MockInterviewDebrief {
  overallScore: number;
  dimensionAverages: {
    starStructure: number;
    quantification: number;
    relevance: number;
    clarity: number;
  };
  topStrengths: string[];
  priorityImprovements: string[];
  summary: string;
}

export interface MockInterviewSession {
  id: string;
  domain: Domain;
  targetRole: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  currentRound: number;
  maxRounds: number;
  questions: MockQuestion[];
  turns: MockInterviewTurn[];
  currentQuestion: MockQuestion | null;
  debrief?: MockInterviewDebrief;
}

export function createMockInterviewSession(
  profile: Partial<Profile>,
  opts?: { jdText?: string; maxRounds?: number }
): MockInterviewSession {
  const p = profile || {};
  const targetRole = engine._clean(p.targetRole) || '目标岗位';
  const jdText = engine._clean(opts && opts.jdText);
  const domain = engine.detectDomain(targetRole + ' ' + jdText + ' ' + (p.skills || '') + ' ' + (p.summary || ''));
  const maxRounds = Math.max(2, Math.min(6, Math.floor((opts && opts.maxRounds) || 4)));

  const stories = pickStories(p, domain, targetRole);
  const jdMatch = jdText
    ? engine.matchJd({
        summary: [p.summary || '', ...stories.map((s) => s.bullet)].filter(Boolean).join(' '),
        skills: pickSkills(p, domain, 20),
        projects: [],
        internships: []
      }, jdText)
    : null;
  const domainQs = DOMAIN_QUESTIONS[domain] || DOMAIN_QUESTIONS.general;

  const questions: MockQuestion[] = [];

  // 1. 项目/实习深挖题（最多 2 题）
  stories.slice(0, Math.min(2, maxRounds - 1)).forEach((st) => {
    questions.push({
      round: questions.length + 1,
      stage: 'project_deep_dive',
      question: `请结合你的${st.kind}「${st.name}」，详细讲一下你是如何做到「${st.bullet}」的？当时遇到最大的技术/业务难点是什么，为什么选择这个方案？`,
      focus: '项目深挖 + STAR 落地细节 + 方案权衡',
      keywords: [st.name, st.role].filter(Boolean),
      source: `${st.kind}：${st.name}`
    });
  });

  // 2. JD 缺失或核心技能追问
  if (questions.length < maxRounds && jdMatch && jdMatch.missing.length) {
    const missingNames = jdMatch.missing
      .map((m) => m.label)
      .filter(Boolean);
    if (missingNames.length) {
      const gap = missingNames.slice(0, 2).join(' / ');
      questions.push({
        round: questions.length + 1,
        stage: 'jd_probe',
        question: `目标岗位 JD 重点要求「${gap}」，但你的简历里体现较少。请谈谈你对这项技术的理解，或者分享一个你快速补齐陌生技术栈的实战案例。`,
        focus: `JD 缺口补齐（${gap}）`,
        keywords: missingNames.slice(0, 3)
      });
    }
  }

  // 3. 领域高频题补齐
  for (const dq of domainQs) {
    if (questions.length >= maxRounds) break;
    questions.push({
      round: questions.length + 1,
      stage: 'jd_probe',
      question: dq.q,
      focus: '专业基础与工程实践',
      keywords: [domain, targetRole].filter(Boolean)
    });
  }

  // 4. 通用行为题兜底
  for (const gq of GENERAL_QUESTIONS) {
    if (questions.length >= maxRounds) break;
    questions.push({
      round: questions.length + 1,
      stage: 'behavioral',
      question: gq.q,
      focus: '综合素质与复盘能力',
      keywords: []
    });
  }

  return {
    id: 'mock-' + Date.now().toString(36),
    domain,
    targetRole,
    status: 'IN_PROGRESS',
    currentRound: 0,
    maxRounds: questions.length,
    questions,
    turns: [],
    currentQuestion: questions[0] || null
  };
}

export function evaluateMockAnswer(
  session: MockInterviewSession,
  answerText: string
): {
  session: MockInterviewSession;
  turn: MockInterviewTurn;
  nextQuestion: MockQuestion | null;
  debrief?: MockInterviewDebrief;
} {
  if (session.status === 'COMPLETED' || !session.currentQuestion) {
    throw new Error('模拟面试已结束');
  }
  const answer = engine._clean(answerText);
  if (!answer) {
    throw new Error('回答内容不能为空');
  }

  const q = session.currentQuestion;
  const hasSituation = /背景|当时|需求|业务|场景|遇到|面临|问题/.test(answer);
  const hasAction = /设计|实现|优化|重构|采用|通过|排查|定位|拆解|搭建|推进/.test(answer);
  const hasResult = /提升|降低|减少|缩短|增长|达成|最终|结果|上线|解决/.test(answer);
  const starHits = [hasSituation, hasAction, hasResult].filter(Boolean).length;
  const starStructure = Math.min(25, 7 + starHits * 6 + (answer.length >= 60 ? 2 : 0));

  const hasNum = /\d/.test(answer) && engine.hasMetric(answer);
  const quantification = hasNum ? 25 : (answer.length >= 80 ? 12 : 8);

  const lower = answer.toLowerCase();
  const kwHits = q.keywords.filter((k) => k && lower.includes(k.toLowerCase())).length;
  const relevance = q.keywords.length
    ? Math.min(25, 13 + Math.round((kwHits / q.keywords.length) * 12))
    : (answer.length >= 50 ? 21 : 15);

  const audit = engine.auditAiFlavor(answer);
  const clarity = Math.max(8, Math.min(25, Math.round((audit.score / 100) * 25)));
  const total = starStructure + quantification + relevance + clarity;

  const strengths: string[] = [];
  const improvements: string[] = [];
  if (starHits >= 2) strengths.push('回答具备清晰的背景-行动-结果脉络');
  else improvements.push('建议按 STAR 结构补充「背景难点 → 个人动作 → 最终结果」');

  if (hasNum) strengths.push('包含具体量化数据，说服力较强');
  else improvements.push('缺少量化指标（如耗时、QPS、转化率、人数等），建议补充具体数字');

  if (clarity >= 20) strengths.push('表达具体克制，较少空洞套话');
  else improvements.push('存在套话或表达偏泛，建议删去虚词、直接陈述具体动作');

  const followUpHint = !hasNum
    ? '追问建议：如果面试官继续问「你这个优化具体带来了多少量化收益？」，请提前准备前后对比数据。'
    : '追问建议：可以进一步准备「如果重做一次，有哪些架构或权衡会不一样？」。';

  const turn: MockInterviewTurn = {
    round: q.round,
    stage: q.stage,
    question: q.question,
    answer,
    score: { starStructure, quantification, relevance, clarity, total },
    strengths,
    improvements,
    followUpHint
  };

  const nextTurns = [...session.turns, turn];
  const nextRound = session.currentRound + 1;
  const done = nextRound >= session.questions.length;
  const nextQuestion = done ? null : session.questions[nextRound]!;

  let debrief: MockInterviewDebrief | undefined;
  if (done) {
    const avg = (fn: (t: MockInterviewTurn) => number) =>
      Math.round(nextTurns.reduce((s, t) => s + fn(t), 0) / nextTurns.length);
    const dimensionAverages = {
      starStructure: avg((t) => t.score.starStructure),
      quantification: avg((t) => t.score.quantification),
      relevance: avg((t) => t.score.relevance),
      clarity: avg((t) => t.score.clarity)
    };
    const overallScore = avg((t) => t.score.total);
    const topStrengths = Array.from(new Set(nextTurns.flatMap((t) => t.strengths))).slice(0, 3);
    const priorityImprovements = Array.from(new Set(nextTurns.flatMap((t) => t.improvements))).slice(0, 3);
    const summary = overallScore >= 80
      ? `整体表现优秀（${overallScore} 分），项目细节与量化表达扎实，重点打磨追问深度即可。`
      : overallScore >= 65
        ? `整体表现良好（${overallScore} 分），建议重点补强量化数据与 STAR 闭环。`
        : `当前得分 ${overallScore} 分，建议先按复盘清单逐条补齐具体动作与量化结果后再练一轮。`;
    debrief = { overallScore, dimensionAverages, topStrengths, priorityImprovements, summary };
  }

  const updated: MockInterviewSession = {
    ...session,
    status: done ? 'COMPLETED' : 'IN_PROGRESS',
    currentRound: nextRound,
    turns: nextTurns,
    currentQuestion: nextQuestion,
    debrief
  };

  return { session: updated, turn, nextQuestion, debrief };
}
