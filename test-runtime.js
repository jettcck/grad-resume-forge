'use strict';

// Agent Runtime 自测（第二阶段）
// 这一层刻意用「假领域」测：说明 agent-core 不依赖 Electron、也不依赖简历业务，
// 业务是通过 RuntimeAdapter 注入的。业务侧的行为由 test-agent.js 守着。
const path = require('path');
const core = require(path.join(__dirname, 'packages', 'agent-core', 'dist', 'index.js'));

let pass = 0, failCnt = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log('✅ PASS:', msg); }
  else { failCnt++; console.log('❌ FAIL:', msg); process.exitCode = 1; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeTool(name, opts) {
  const o = opts || {};
  const calls = { count: 0 };
  const spec = {
    name,
    description: name + ' 工具',
    // 默认 schema 允许 id/text 这类常见入参：运行时校验会拒绝「未声明的参数」，
    // 所以假工具也得把参数声明清楚（这本身就说明校验在工作）。
    inputSchema: o.schema || {
      type: 'object',
      properties: { id: { type: 'string' }, text: { type: 'string' } },
      required: []
    },
    permission: o.permission || 'readonly',
    timeoutMs: o.timeoutMs || 200,
    maxRetries: o.maxRetries == null ? 1 : o.maxRetries,
    idempotent: o.idempotent !== false,
    cacheResult: o.cacheResult,
    execute: async (args) => {
      calls.count++;
      if (o.behavior) return o.behavior(args, calls.count);
      return { ok: name, args };
    }
  };
  return { spec, calls };
}

/** 一个最小的假适配器：按脚本产出工具调用，收工时的完成度由 checksFn 给 */
function makeAdapter(opts) {
  const messages = [];
  let step = 0;
  const script = opts.script;
  const state = { jdAnalyzed: false, audited: false, acceptedIds: [], rejected: [], attemptedIds: [] };
  return {
    state,
    adapter: {
      initialMessages: () => messages,
      decide: async () => {
        const entry = script[Math.min(step, script.length - 1)];
        step++;
        if (typeof entry.tokens === 'number') return { content: '', calls: entry.calls || [], tokens: entry.tokens };
        return { content: entry.content || '', calls: entry.calls || [] };
      },
      pushAssistant: () => {},
      pushToolResult: (msgs, call, outcome) => {
        msgs.push({ tool: call.name, ok: outcome.ok });
        if (call.name === 'analyze') state.jdAnalyzed = true;
        if (call.name === 'audit') state.audited = true;
        if (call.name === 'rewrite' && outcome.ok) {
          state.attemptedIds.push('b0');
          state.acceptedIds.push('b0');
        }
      },
      snapshot: () => ({
        targetIds: opts.targetIds || ['b0'],
        jdAnalyzed: state.jdAnalyzed,
        audited: state.audited,
        acceptedIds: state.acceptedIds,
        rejected: state.rejected,
        attemptedIds: state.attemptedIds,
        retryCounts: {}
      }),
      evaluateCompletion: () => (opts.checksFn ? opts.checksFn(state) : [
        { key: 'jd_analyzed', ok: state.jdAnalyzed, critical: true, label: '未分析 JD' },
        { key: 'accepted', ok: state.acceptedIds.length > 0, critical: true, label: '无改写过门' }
      ]),
      finalize: () => ({ note: 'finalized' })
    }
  };
}

(async () => {
  // ============================================================
  //  1) 状态机
  // ============================================================
  {
    const sm = new core.RunStateMachine('r1', 't1', core.DEFAULT_BUDGET);
    assert(sm.status === 'CREATED', '初始状态 CREATED');
    assert(core.canTransition('CREATED', 'PLANNING') === true, '允许 CREATED → PLANNING');
    assert(core.canTransition('COMPLETED', 'EXECUTING_TOOLS') === false, '终态不可再转移');
    let threw = '';
    try { sm.transition('COMPLETED'); } catch (e) { threw = e.message; }
    assert(/非法状态转移/.test(threw), '非法转移直接抛错（CREATED → COMPLETED）：' + threw);
    sm.transition('PLANNING', 'planning', 1000);
    sm.transition('EXECUTING_TOOLS', 'step1', 1001);
    sm.settle('CANCELLED', '用户取消', 1002);
    assert(sm.status === 'CANCELLED' && sm.isTerminal(), '可结算为 CANCELLED 且是终态');
    sm.settle('COMPLETED', 'completed', 1003);
    assert(sm.status === 'CANCELLED', '已到终态后 settle 不会覆盖结果');
    assert(sm.transitions().length === 3, '状态转移历史可查（' + sm.transitions().length + ' 条）');
    assert(core.isTerminal('FAILED') && core.isTerminal('COMPLETED'), 'isTerminal 覆盖三种终态');
  }

  // ============================================================
  //  2) 工具注册层：校验 / 未知工具 / 超时 / 幂等与重试
  // ============================================================
  {
    const budget = Object.assign({}, core.DEFAULT_BUDGET);
    const usage = core.emptyUsage();
    const reg = new core.ToolRegistry({ runId: 'r2', budget, usage });
    const good = makeTool('ok_tool', {
      schema: {
        type: 'object',
        properties: { text: { type: 'string', maxLength: 10 }, items: { type: 'array', maxItems: 2, items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } },
        required: ['text']
      }
    });
    reg.register(good.spec);

    const unknown = await reg.call('nope', {}, undefined, 1);
    assert(unknown.ok === false && unknown.errorType === 'unknown_tool', '未知工具被拦截（' + unknown.error + '）');

    const missing = await reg.call('ok_tool', {}, undefined, 1);
    assert(missing.ok === false && missing.errorType === 'validation' && /缺少必填/.test(missing.error), '缺必填参数 → validation：' + missing.error);

    const wrongType = await reg.call('ok_tool', { text: 123 }, undefined, 1);
    assert(wrongType.ok === false && /应为字符串/.test(wrongType.error), '参数类型错 → validation：' + wrongType.error);
    assert(!!wrongType.issue && wrongType.issue.path === 'text' && wrongType.issue.expected === 'string' &&
      wrongType.issue.received === 'number',
      '校验错误带结构化字段（path=' + (wrongType.issue && wrongType.issue.path) +
      ' expected=' + (wrongType.issue && wrongType.issue.expected) +
      ' received=' + (wrongType.issue && wrongType.issue.received) + '）');

    const undeclared = await reg.call('ok_tool', { text: 'a', extra: 1 }, undefined, 1);
    assert(undeclared.ok === false && /未声明/.test(undeclared.error), '未声明参数被拒：' + undeclared.error);

    const tooLong = await reg.call('ok_tool', { text: 'x'.repeat(11) }, undefined, 1);
    assert(tooLong.ok === false && /太长/.test(tooLong.error), '超长字符串被拒：' + tooLong.error);

    const badItems = await reg.call('ok_tool', { text: 'a', items: [{ id: 1 }] }, undefined, 1);
    assert(badItems.ok === false && /应为字符串/.test(badItems.error), '数组元素字段类型错被拒：' + badItems.error);
    assert(!!badItems.issue && badItems.issue.path === 'items[0].id',
      '数组元素错误的 path 精确到下标与字段（' + (badItems.issue && badItems.issue.path) + '）');

    const okCall = await reg.call('ok_tool', { text: 'a', items: [{ id: 'x' }] }, undefined, 2);
    assert(okCall.ok === true && okCall.meta.attempts === 1, '合法调用成功且 attempts=1');
    assert(usage.validationErrors >= 4, '被拒次数计入 usage.validationErrors（' + usage.validationErrors + ' 次）');
    assert(usage.repairs === 1, '被拒后同一工具用合法参数跑通 → 记一次自修复（repairs=' + usage.repairs + '）');

    // 同一个错误反复犯 → 叫停（否则模型会一直用同一个错参数烧预算）
    {
      const usage2 = core.emptyUsage();
      const reg2 = new core.ToolRegistry({ runId: 'r2b', budget: Object.assign({}, core.DEFAULT_BUDGET), usage: usage2 });
      const rep = makeTool('repeat_tool', {
        schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
      });
      reg2.register(rep.spec);
      const bad1 = await reg2.call('repeat_tool', { text: 1 }, undefined, 1);
      const bad2 = await reg2.call('repeat_tool', { text: 1 }, undefined, 2);
      const bad3 = await reg2.call('repeat_tool', { text: 1 }, undefined, 3);
      assert(bad1.errorType === 'validation' && bad2.errorType === 'validation',
        '同一个错误前两次仍按 validation 返回（给模型修复机会）');
      assert(bad3.errorType === 'validation_exhausted' && /连续出现 3 次/.test(bad3.error),
        '同一个错误第 3 次 → validation_exhausted：' + bad3.error);
      assert(rep.calls.count === 0, '被拒的调用从未真正执行工具（执行 ' + rep.calls.count + ' 次）');
    }

    // 幂等：同样入参第二次不再真正执行
    const again = await reg.call('ok_tool', { text: 'a', items: [{ id: 'x' }] }, undefined, 3);
    assert(again.ok === true && again.meta.idempotentHit === true && good.calls.count === 1,
      '幂等命中：同样入参不重复执行（实际执行 ' + good.calls.count + ' 次）');

    let revision = 1;
    const stateful = makeTool('stateful_tool', { cacheResult: false, behavior: () => revision });
    reg.register(stateful.spec);
    await reg.call('stateful_tool', {}, undefined, 3);
    revision = 2;
    const fresh = await reg.call('stateful_tool', {}, undefined, 3);
    assert(fresh.ok && fresh.data === 2 && !fresh.meta.idempotentHit && stateful.calls.count === 2,
      '关闭结果缓存后，同一入参读取更新后的上下文');
    let repairAttempts = 0;
    const noCacheRetry = makeTool('no_cache_retry', { cacheResult: false, behavior: () => {
      if (++repairAttempts === 1) throw new Error('临时失败');
      return '恢复成功';
    } });
    reg.register(noCacheRetry.spec);
    const repaired = await reg.call('no_cache_retry', {}, undefined, 3);
    assert(repaired.ok && repaired.meta.attempts === 2,
      '关闭结果缓存仍保留幂等工具的异常重试');

    // 超时：幂等工具会重试，但最终仍以 timeout 收场
    const slow = makeTool('slow_tool', { timeoutMs: 30, maxRetries: 1, behavior: () => sleep(100).then(() => 'never') });
    reg.register(slow.spec);
    const timedOut = await reg.call('slow_tool', {}, undefined, 4);
    assert(timedOut.ok === false && timedOut.errorType === 'timeout', '超时被识别（' + timedOut.error + '）');

    // 非幂等工具不重试：重复执行可能造成重复写入
    const flaky = makeTool('flaky_write', {
      idempotent: false, maxRetries: 3,
      behavior: () => { throw new Error('第一次失败'); }
    });
    reg.register(flaky.spec);
    const noRetry = await reg.call('flaky_write', {}, undefined, 5);
    assert(noRetry.ok === false && flaky.calls.count === 1, '非幂等工具失败不重试（执行 ' + flaky.calls.count + ' 次）');

    // 幂等工具失败会重试
    let attempts = 0;
    const retryable = makeTool('retry_tool', {
      maxRetries: 2,
      behavior: () => { attempts++; if (attempts < 2) throw new Error('先失败一次'); return '第二次成功'; }
    });
    reg.register(retryable.spec);
    const retried = await reg.call('retry_tool', {}, undefined, 6);
    assert(retried.ok === true && retried.meta.attempts === 2, '幂等工具失败后重试成功（attempts=' + retried.meta.attempts + '）');
  }

  // ============================================================
  //  3) 预算：工具次数 / token / 时长
  // ============================================================
  {
    const usage = core.emptyUsage();
    const budget = Object.assign({}, core.DEFAULT_BUDGET, { maxToolCalls: 1 });
    const reg = new core.ToolRegistry({ runId: 'r3', budget, usage });
    const t = makeTool('t');
    reg.register(t.spec);
    const first = await reg.call('t', {}, undefined, 1);
    const second = await reg.call('t', {}, undefined, 2);
    assert(first.ok === true, '预算内第一次调用成功');
    assert(second.ok === false && second.errorType === 'budget', '超出工具次数预算被拦（' + second.error + '）');

    const usage2 = core.emptyUsage();
    usage2.tokens = 999;
    const reg2 = new core.ToolRegistry({ runId: 'r4', budget: Object.assign({}, core.DEFAULT_BUDGET, { maxTokens: 100 }), usage: usage2 });
    reg2.register(makeTool('t2').spec);
    const overTokens = await reg2.call('t2', {}, undefined, 1);
    assert(overTokens.ok === false && /token/.test(overTokens.error), 'token 预算用尽被拦（' + overTokens.error + '）');
  }

  // ============================================================
  //  4) Runtime：正常收工 / 取消 / 超时 / 运行记录 / 脱敏 / 回放
  // ============================================================
  {
    const store = core.createMemoryRunStore();
    const t = makeTool('rewrite', { permission: 'write' });
    const a = makeAdapter({
      script: [
        { calls: [{ name: 'analyze', args: {} }] },
        { calls: [{ name: 'rewrite', args: { id: 'b0' } }] },
        { calls: [{ name: 'submit_result', args: {} }] }
      ]
    });
    const out = await core.runAgentRuntime({
      adapter: a.adapter,
      tools: [
        Object.assign({}, t.spec, { name: 'analyze' }),
        t.spec,
        makeTool('audit').spec
      ],
      budget: { maxSteps: 6 },
      store,
      taskId: 'unit-task',
      inputSnapshot: core.buildInputSnapshot({
        itemCount: 1, sections: { projects: 1 },
        jd: '一份很长的 JD 原文，里面写着「招聘后端工程师，熟悉 Redis 与 Kafka」', profileDigestSource: '{"name":"张三"}'
      })
    });
    assert(out.status === 'COMPLETED' && out.finished === true, '正常流程收工为 COMPLETED');
    assert(out.stepsUsed === 3, '步数与脚本一致（' + out.stepsUsed + '）');
    assert(out.record.usage.toolCalls === 2, '运行记录记下工具调用次数（' + out.record.usage.toolCalls + '）');
    assert(out.trace.length >= 2 && out.trace.every((e) => typeof e.latencyMs === 'number'), 'trace 每条都有耗时');
    assert(out.record.inputSnapshot.jdLength > 0 && /^[0-9a-f]{8}:\d+$/.test(out.record.inputSnapshot.jdDigest),
      '输入快照只留长度与指纹（' + out.record.inputSnapshot.jdDigest + '）');
    const serialized = JSON.stringify(out.record);
    assert(!serialized.includes('熟悉 Redis 与 Kafka'), '运行记录里不含 JD 原文（脱敏生效）');
    assert(!serialized.includes('"name":"张三"'), '运行记录里不含简历正文（脱敏生效）');
    assert(store.list().length === 1 && store.get(out.runId) && store.get(out.runId).taskId === 'unit-task',
      '运行记录可列表、可按 runId 取回');
    assert(store.clear() === 1 && store.list().length === 0, '运行记录可清理');

    // 收工校验通过不代表收尾成功；异常必须反映到结果和持久化记录。
    for (const partial of [false, true]) {
      const broken = makeAdapter({
        script: [{ calls: [{ name: 'submit_result', args: {} }] }],
        checksFn: () => partial ? [{ key: 'missing', critical: true, ok: false, label: '未完成' }] : []
      }).adapter;
      broken.finalize = () => { throw new Error('finalize-regression'); };
      const failed = await core.runAgentRuntime({ adapter: broken, tools: [], store, budget: { maxSteps: 4 } });
      assert(failed.status === 'FAILED' && failed.finished === false,
        (partial ? '部分完成' : '完成') + '候选收尾失败返回 FAILED');
      assert(failed.record.status === 'FAILED' && store.get(failed.runId).status === 'FAILED' &&
        /finalize-regression/.test(failed.loopError), '收尾失败持久化失败状态和真实错误');
    }
    store.clear();

    // 取消：保留已完成的改写，状态为 CANCELLED
    const controller = new AbortController();
    const t2 = makeTool('rewrite2', { permission: 'write' });
    const a2 = makeAdapter({
      script: [
        { calls: [{ name: 'rewrite2', args: { id: 'b0' } }] },
        { calls: [{ name: 'rewrite2', args: { id: 'b0' } }] }
      ]
    });
    const origPush = a2.adapter.pushToolResult;
    a2.adapter.pushToolResult = (msgs, call, outcome) => {
      origPush(msgs, call, outcome);
      controller.abort(); // 第一次写入后用户点了取消
    };
    const cancelled = await core.runAgentRuntime({
      adapter: a2.adapter,
      tools: [t2.spec],
      signal: controller.signal,
      budget: { maxSteps: 6 }
    });
    assert(cancelled.status === 'CANCELLED' && cancelled.cancelled === true, '取消后状态为 CANCELLED');
    assert(t2.calls.count === 1, '取消发生在安全点：已完成的工具调用保留（' + t2.calls.count + ' 次）');
    assert(cancelled.record.cancelReason === '用户取消', '运行记录写明取消原因');

    // 取消发生在「模型正在思考」时：中断异常不能被记成模型出错（FAILED）
    const ctrl2 = new AbortController();
    let decideCalled = 0;
    const slowAdapter = makeAdapter({ script: [{ calls: [] }] }).adapter;
    slowAdapter.decide = async (_msgs, signal) => {
      decideCalled++;
      // 模拟「HTTP 请求被中止」：等信号，然后抛 AbortError（和 fetch 被 abort 时一致）
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 50);
        if (signal) {
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            const e = new Error('The operation was aborted');
            e.name = 'AbortError';
            reject(e);
          }, { once: true });
        }
      });
      return { content: '', calls: [] };
    };
    const stepEvents = [];
    const abortMidway = core.runAgentRuntime({
      adapter: slowAdapter, tools: [makeTool('noop').spec], signal: ctrl2.signal, budget: { maxSteps: 4 },
      onStep: (ev) => stepEvents.push(ev)
    });
    await new Promise((r) => setTimeout(r, 10));
    ctrl2.abort();
    const midway = await abortMidway;
    assert(decideCalled === 1, '模型决策确实被调用过一次（' + decideCalled + '）');
    assert(midway.status === 'CANCELLED' && midway.cancelled === true,
      '取消中断模型请求 → 记为 CANCELLED 而不是 FAILED（实得 ' + midway.status + '）');
    assert(!midway.loopError, '不留下误导性的「模型错误」（loopError=' + JSON.stringify(midway.loopError) + '）');
    assert(stepEvents.some((ev) => /已取消/.test(ev.label || '')), '步骤事件里如实记下「模型请求已中断」');

    // 时长预算：假装时间已经用掉
    let fake = 0;
    const t3 = makeTool('slowstep');
    const a3 = makeAdapter({ script: [{ calls: [{ name: 'slowstep', args: {} }] }, { calls: [{ name: 'slowstep', args: {} }] }] });
    const timedOut = await core.runAgentRuntime({
      adapter: a3.adapter,
      tools: [t3.spec],
      budget: { maxSteps: 6, maxDurationMs: 50 },
      now: () => { fake += 60; return fake; }
    });
    assert(timedOut.timedOut === true && timedOut.status === 'FAILED', '超时长预算终止并标 FAILED');
    assert(/超时/.test(timedOut.loopError || ''), '错误信息说明是超时（' + timedOut.loopError + '）');

    // token 预算：适配器上报 token 后，后续工具调用应被预算拦住
    const t4 = makeTool('tok');
    const a4 = makeAdapter({ script: [{ calls: [{ name: 'tok', args: {} }], tokens: 5000 }, { calls: [{ name: 'tok', args: {} }] }] });
    const overTokens = await core.runAgentRuntime({ adapter: a4.adapter, tools: [t4.spec], budget: { maxSteps: 6, maxTokens: 1000 } });
    assert(t4.calls.count === 0, 'token 已超预算时工具不执行（执行 ' + t4.calls.count + ' 次）');
    assert(/token/.test(overTokens.trace.map((x) => x.outputSummary).join(' ')), 'trace 里能查到预算拦截原因');
    assert(overTokens.record.usage.tokens === 5000, '运行记录累计 token（' + overTokens.record.usage.tokens + '）');

    // 回放（显式开启入参留档）：按记录里的工具调用重跑一遍，不花模型调用。
    // 这里刻意用**超过 12 字**的正文：短文本即使脱敏也读得出来，测不出「开关没生效」
    // （旧测试用 4 个字的『改写内容』，所以没发现工具层先脱敏导致开关形同虚设）。
    const store2 = core.createMemoryRunStore();
    const t5 = makeTool('rewrite3', { permission: 'write' });
    const longSecret = '负责订单系统开发，支撑日活三万，覆盖三条业务线';
    const a5 = makeAdapter({ script: [
      { calls: [{ name: 'rewrite3', args: { id: 'b0', text: longSecret } }] },
      { calls: [{ name: 'submit_result', args: {} }] }
    ] });
    const run = await core.runAgentRuntime({
      adapter: a5.adapter, tools: [t5.spec], budget: { maxSteps: 4 }, store: store2,
      storeTraceArgs: true // 为了能按记录完整回放，显式开启入参留档
    });
    const record = store2.get(run.runId);
    assert(JSON.stringify(record).includes(longSecret),
      '显式开启时入参原文确实留在记录里（此前工具层已先脱敏，开着也没用）');
    const replay = await core.replayRun(record, { tools: [t5.spec] });
    assert(replay.okCount === 1 && replay.errorCount === 0 && replay.skipped === 0,
      '显式留档时可完整回放（成功 ' + replay.okCount + '，跳过 ' + replay.skipped + '）');
    assert(replay.steps[0].tool === 'rewrite3' && JSON.stringify(replay.steps[0].data).includes(longSecret),
      '回放使用的是记录下来的入参原文');
    assert(t5.calls.count === 2, '回放确实又执行了工具（累计 ' + t5.calls.count + ' 次）');

    // 默认（不留正文）时的两个硬要求：记录里没有正文；回放如实报告跳过多少步
    const store3 = core.createMemoryRunStore();
    const t6 = makeTool('rewrite4', { permission: 'write' });
    const secret = '负责订单系统开发，支撑日活 3 万';
    const a6 = makeAdapter({ script: [
      { calls: [{ name: 'rewrite4', args: { id: 'b0', text: secret } }] },
      { calls: [{ name: 'submit_result', args: {} }] }
    ] });
    const run3 = await core.runAgentRuntime({ adapter: a6.adapter, tools: [t6.spec], budget: { maxSteps: 4 }, store: store3 });
    const rec3 = store3.get(run3.runId);
    const text3 = JSON.stringify(rec3);
    assert(!text3.includes(secret), '默认不落正文：记录里找不到改写内容（' + secret.length + ' 字）');
    const redacted = rec3.trace.find((x) => x.tool === 'rewrite4');
    assert(!!redacted && redacted.args && redacted.args.id === 'b0',
      '脱敏后仍保留可核对的条目 id');
    assert(typeof redacted.args.text.digest === 'string' && redacted.args.text.len > 0,
      '脱敏后保留长度与指纹（可核对同一份内容，但读不出内容）');
    assert(!/负责订单|日活/.test(text3), '出参摘要同样不落正文（只脱敏入参不够）');
    const replay3 = await core.replayRun(rec3, { tools: [t6.spec] });
    assert(replay3.okCount === 0 && replay3.skipped >= 1,
      '默认脱敏时回放如实跳过（跳过 ' + replay3.skipped + ' 步），不拿空入参去猜');
  }

  // 预算边界回归：模型返回、submit_result、重试与异步等待都不得绕过预算。
  {
    const complete = () => [{ key: 'done', ok: true, critical: true, label: 'done' }];
    let clock = 0;
    const late = makeAdapter({ script: [], checksFn: complete }).adapter;
    late.decide = async () => { clock = 100; return { content: '', calls: [{ name: 'submit_result', args: {} }] }; };
    const lateResult = await core.runAgentRuntime({ adapter: late, tools: [], now: () => clock, budget: { maxDurationMs: 10 } });
    assert(lateResult.timedOut && lateResult.status === 'FAILED' && !lateResult.finished, '模型返回已经超时，submit_result 不得标记 COMPLETED');
    assert(lateResult.record.usage.ms === 100, '模型请求返回后立即刷新墙钟用量');

    let decisions = 0;
    const tokenAdapter = makeAdapter({ script: [], checksFn: complete }).adapter;
    tokenAdapter.decide = async () => { decisions++; return { content: '', tokens: 6, calls: [{ name: 'submit_result', args: {} }] }; };
    const tokens = await core.runAgentRuntime({ adapter: tokenAdapter, tools: [], budget: { maxTokens: 5 } });
    assert(tokens.status === 'FAILED' && !tokens.finished && decisions === 1, 'token 超预算后不执行收工，也不再请求模型');
    assert(tokens.record.usage.tokens === 6 && /token/.test(tokens.loopError), '记录已消耗 token 和预算终止原因');

    const hung = makeAdapter({ script: [], checksFn: complete }).adapter;
    let deadlineSignal;
    hung.decide = (_msgs, signal) => { deadlineSignal = signal; return new Promise(() => {}); };
    const start = Date.now();
    const deadline = await core.runAgentRuntime({ adapter: hung, tools: [], budget: { maxDurationMs: 20 } });
    assert(deadline.timedOut && deadline.status === 'FAILED' && deadlineSignal.aborted && Date.now() - start < 1000, '无响应模型也在期限到达时结束，信号通知适配器');

    const usage = core.emptyUsage(); let calls = 0;
    const reg = new core.ToolRegistry({ runId: 'retry-limit', budget: { ...core.DEFAULT_BUDGET, maxToolCalls: 1 }, usage, now: () => 0 });
    const retry = makeTool('limited', { maxRetries: 2, behavior: () => { calls++; throw new Error('transient'); } });
    reg.register(retry.spec);
    const limited = await reg.call('limited', {}, undefined, 1);
    assert(!limited.ok && limited.errorType === 'budget' && calls === 1 && usage.toolCalls === 1, '每次重试前检查调用预算，上限 1 次只执行 1 次');
    assert(limited.meta.attempts === 1 && usage.retries === 0, '没有实际重试时 attempts 和 retries 不虚增');

    let elapsed = 0; let slowCalls = 0;
    const durationUsage = core.emptyUsage();
    const durationReg = new core.ToolRegistry({ runId: 'retry-deadline', budget: { ...core.DEFAULT_BUDGET, maxDurationMs: 10 }, usage: durationUsage, now: () => elapsed });
    durationReg.register(makeTool('late-retry', { maxRetries: 2, behavior: () => { slowCalls++; elapsed = 100; throw new Error('transient'); } }).spec);
    const lateRetry = await durationReg.call('late-retry', {}, undefined, 1);
    assert(lateRetry.errorType === 'budget' && slowCalls === 1 && durationUsage.ms === 100, '工具失败后刷新墙钟，已超时不得重试');

    const retryUsage = core.emptyUsage(); let attempts = 0;
    const retryReg = new core.ToolRegistry({ runId: 'retry-count', budget: core.DEFAULT_BUDGET, usage: retryUsage, now: () => 0 });
    retryReg.register(makeTool('flaky', { maxRetries: 1, behavior: () => { if (++attempts === 1) throw new Error('transient'); return 'ok'; } }).spec);
    const repaired = await retryReg.call('flaky', {}, undefined, 1);
    assert(repaired.ok && repaired.meta.attempts === 2 && retryUsage.retries === 1, '失败一次后成功，实际重试次数恰好为 1');

    // ---------- AbortSignal 级联取消：超时与外部取消都必须真正通知工具 ----------
    let timeoutToolSignal = null;
    const abortReg = new core.ToolRegistry({ runId: 'abort-cascade', budget: core.DEFAULT_BUDGET, usage: core.emptyUsage() });
    abortReg.register({
      name: 'slow_io', description: 'slow', inputSchema: { type: 'object', properties: {} },
      permission: 'readonly', timeoutMs: 25, maxRetries: 0, idempotent: true,
      execute: (_args, _ctx, signal) => new Promise((_resolve, reject) => {
        timeoutToolSignal = signal;
        signal?.addEventListener('abort', () => reject(new Error('aborted-by-timeout')), { once: true });
      })
    });
    const timedOutCall = await abortReg.call('slow_io', {}, undefined, 1);
    assert(!timedOutCall.ok && timedOutCall.errorType === 'timeout' && timeoutToolSignal && timeoutToolSignal.aborted === true,
      '单工具超时触发传给 execute 的 AbortSignal（真正通知底层中止）');

    let cancelToolSignal = null;
    let cancelExecutions = 0;
    const extCtrl = new AbortController();
    const cancelReg = new core.ToolRegistry({ runId: 'abort-external', budget: core.DEFAULT_BUDGET, usage: core.emptyUsage() });
    cancelReg.register({
      name: 'cancellable_io', description: 'cancellable', inputSchema: { type: 'object', properties: {} },
      permission: 'readonly', timeoutMs: 5000, maxRetries: 2, idempotent: true,
      execute: (_args, _ctx, signal) => new Promise((_resolve, reject) => {
        cancelExecutions++;
        cancelToolSignal = signal;
        signal?.addEventListener('abort', () => reject(new Error('cancelled-by-parent')), { once: true });
      })
    });
    const pendingCall = cancelReg.call('cancellable_io', {}, undefined, 1, extCtrl.signal);
    await new Promise((r) => setTimeout(r, 15));
    extCtrl.abort();
    const cancelledCall = await pendingCall;
    assert(!cancelledCall.ok && cancelToolSignal && cancelToolSignal.aborted === true && cancelExecutions === 1,
      '外部取消级联到在途工具 AbortSignal 且不再重试（执行次数=' + cancelExecutions + '）');
  }

  console.log('\nAgent Runtime 自测完成:', pass, 'passed,', failCnt, 'failed | exitCode =', process.exitCode || 0);
})().catch((e) => {
  console.error('❌ 测试异常：', e && e.stack ? e.stack : e);
  process.exit(1);
});
