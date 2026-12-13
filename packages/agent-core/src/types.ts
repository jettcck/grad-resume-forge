'use strict';

// ============================================================
//  agent-core 类型定义
//  这一层刻意不认识 Electron、不认识简历业务：业务通过 RuntimeAdapter 注入进来。
//  目标是把「可控的 Agent Runtime」做成可以单独测试、单独运行（CLI）、单独复用的模块。
// ============================================================

/** 运行状态机。终态：COMPLETED / FAILED / CANCELLED */
export type RunStatus =
  | 'CREATED'
  | 'ANALYZING_JD'
  | 'PLANNING'
  | 'EXECUTING_TOOLS'
  | 'VALIDATING'
  | 'CRITIC_REVIEW'
  | 'WAITING_HUMAN_APPROVAL'
  | 'COMPLETED'
  /** 产出可用（有改写过校验门）但关键步骤没做完：既不是成功，也不该按失败丢掉结果 */
  | 'PARTIAL'
  | 'FAILED'
  | 'CANCELLED';

export const TERMINAL_STATUSES: ReadonlyArray<RunStatus> = ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'];

/** 预算：一次运行最多花多少步 / 多少次工具调用 / 多少时间 / 多少 token */
export interface Budget {
  maxSteps: number;
  maxToolCalls: number;
  maxDurationMs: number;
  maxTokens: number;
}

export const DEFAULT_BUDGET: Budget = {
  maxSteps: 12,
  maxToolCalls: 40,
  maxDurationMs: 180_000,
  maxTokens: 120_000
};

export interface RunUsage {
  steps: number;
  toolCalls: number;
  retries: number;
  ms: number;
  tokens: number;
  /** 入参校验被拒的次数（不含未知工具/预算拒绝） */
  validationErrors: number;
  /** 「先被拒、随后同一工具用合法参数成功」的次数：模型自修复的计量 */
  repairs: number;
}

export function emptyUsage(): RunUsage {
  return { steps: 0, toolCalls: 0, retries: 0, ms: 0, tokens: 0, validationErrors: 0, repairs: 0 };
}

// ---------- 工具 ----------
/** 够用的 JSON Schema 子集：只校验我们真正会用到的形状，不追求完整实现 */
export interface JsonSchemaLite {
  type: 'object';
  properties?: Record<string, {
    type: 'string' | 'number' | 'boolean' | 'array' | 'object';
    description?: string;
    minLength?: number;
    maxLength?: number;
    maxItems?: number;
    items?: {
      type: 'string' | 'number' | 'boolean' | 'object';
      properties?: Record<string, { type: 'string' | 'number' | 'boolean'; minLength?: number; maxLength?: number; description?: string }>;
      required?: string[];
    };
  }>;
  required?: string[];
}

export type ToolErrorType = 'validation' | 'validation_exhausted' | 'timeout' | 'runtime' | 'unknown_tool' | 'budget';

export interface ToolMeta {
  attempts: number;
  latencyMs: number;
  /** 幂等命中：同样的入参已经执行过，直接返回上次结果（不再产生副作用） */
  idempotentHit: boolean;
}

/**
 * 结构化校验错误：为什么要给字段而不是只给一句话？
 * 模型能修的是「rewrites 应该是数组，收到 string」这类可执行信息；
 * 只给「参数不合法」它只能瞎猜，于是重试也错，白烧预算。
 */
export interface ValidationIssue {
  /** 出错位置：'(root)' / 'rewrites' / 'rewrites[0].text' */
  path: string;
  /** 期望的类型或约束 */
  expected: string;
  /** 实际收到的类型（或 'undefined'） */
  received: string;
  /** 一句可直接展示的中文说明（保持既有报错文案） */
  message: string;
}

export type ToolOutcome =
  | { ok: true; data: unknown; meta: ToolMeta }
  | { ok: false; error: string; errorType: ToolErrorType; meta: ToolMeta; issue?: ValidationIssue };

export interface ToolSpec<A = Record<string, unknown>, C = unknown> {
  name: string;
  description: string;
  inputSchema: JsonSchemaLite;
  /** readonly 工具不产生副作用；write 工具需要考虑幂等与重试风险 */
  permission: 'readonly' | 'write';
  timeoutMs: number;
  maxRetries: number;
  /** 幂等工具才允许自动重试（非幂等的写操作重试可能造成重复写入） */
  idempotent: boolean;
  /** false 时每次重新执行；幂等重试仍可用，适合结果依赖可变上下文的工具。 */
  cacheResult?: boolean;
  /** 第三参数 signal 会在单工具超时或外部取消时触发，供工具中止底层请求/子进程 */
  execute(args: A, ctx: C, signal?: AbortSignal): Promise<unknown> | unknown;
}

// ---------- 可观测性 ----------
export interface TraceEntry {
  runId: string;
  stepId: number;
  tool: string;
  inputSummary: string;
  outputSummary: string;
  latencyMs: number;
  retryCount: number;
  /** 该步消耗的 token（适配器没给就是 null，不猜） */
  tokens: number | null;
  errorType: ToolErrorType | null;
  startedAt: number;
  /** 回放用：入参（字符串按 300 字截断，避免把整份简历写进日志） */
  args?: unknown;
}

/** 脱敏后的输入快照：不保存简历正文、姓名与 JD 原文，只留可核对的结构信息与摘要指纹 */
export interface InputSnapshot {
  itemCount: number;
  sections: Record<string, number>;
  jdLength: number;
  jdDigest: string;
  profileDigest: string;
}

export interface RunRecord {
  runId: string;
  taskId: string;
  status: RunStatus;
  currentStep: string;
  createdAt: number;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  cancelReason: string | null;
  inputSnapshot: InputSnapshot;
  budget: Budget;
  usage: RunUsage;
  trace: TraceEntry[];
  /** 运行结果摘要（回放与复盘用） */
  result?: unknown;
  /** 本次运行用的提示词版本（如 agentic-system-v1）；评测复现必须带这个字段 */
  promptVersion?: string;
}

// ---------- 运行时 ----------
export interface RuntimeStepEvent {
  runId: string;
  stepId: number;
  tool: string;
  label: string;
  ok: boolean;
  ms: number;
  detail: string;
  retryCount?: number;
}

export interface CompletionCheck {
  key: string;
  ok: boolean;
  critical: boolean;
  label: string;
}

/** 领域适配器：core 只负责「怎么跑」，业务语义由应用侧实现 */
export interface RuntimeAdapter {
  /** 初始消息（含系统提示与工具清单） */
  initialMessages(): unknown[];
  /** 让模型决策下一步 */
  decide(messages: unknown[], signal?: AbortSignal): Promise<{
    content: string;
    calls: Array<{ name: string; args: Record<string, unknown>; rawId?: string }>;
    raw?: unknown;
    tokens?: number | null;
  }>;
  /** 把 assistant 回复写回消息列表 */
  pushAssistant(messages: unknown[], reply: { content: string; raw?: unknown; calls: Array<{ name: string; args: Record<string, unknown>; rawId?: string }> }): void;
  /** 把一次工具结果写回消息列表 */
  pushToolResult(messages: unknown[], call: { name: string; rawId?: string }, outcome: ToolOutcome): void;
  /** 当前进度快照：用于收工校验 */
  snapshot(): {
    /** 本次任务的目标条目 id（覆盖度＝其中有多少条被碰过） */
    targetIds: string[];
    jdAnalyzed: boolean;
    audited: boolean;
    acceptedIds: string[];
    rejected: Array<{ id: string; reason: string }>;
    attemptedIds: string[];
    /** 每个条目被提交过几次（判断拒收后有没有重试） */
    retryCounts?: Record<string, number>;
  };
  /** 完成度检查（critical 缺失才算没干完，advisory 只记录） */
  evaluateCompletion(): CompletionCheck[];
  /** 收工时做最终复测（应用侧算分），返回值会进结果与运行记录 */
  finalize(): unknown;
}

export interface RuntimeOptions {
  runId?: string;
  taskId?: string;
  adapter: RuntimeAdapter;
  tools: ToolSpec[];
  budget?: Partial<Budget>;
  /** 脱敏后的输入快照（简历/JD 不存正文，只存结构与指纹） */
  inputSnapshot?: InputSnapshot;
  /**
   * 是否在 trace 里保留工具入参原文（默认 false）。
   * 关闭时只记 id/长度/指纹 —— 记录里不会出现简历正文；代价是无法「按记录完整回放」，
   * 回放会如实报告跳过了多少步，而不是拿空入参去猜。
   */
  storeTraceArgs?: boolean;
  /** 取消信号：外部（用户点取消）触发后，运行时在安全点退出并标记 CANCELLED */
  signal?: AbortSignal;
  onStep?: (ev: RuntimeStepEvent) => void;
  store?: RunStore;
  /** 本次运行使用的提示词版本（写进运行记录，评测时用来复现） */
  promptVersion?: string;
  /** 时钟注入：测试里可以假装时间流逝，不必真的等 */
  now?: () => number;
  /** 收集一次运行的完成度/用量等额外结果 */
  onFinish?: (record: RunRecord) => void;
}

export interface RunStore {
  append(rec: RunRecord): void;
  /** 最近的运行在前 */
  list(limit?: number): RunRecord[];
  get(runId: string): RunRecord | null;
  clear(): number;
}
