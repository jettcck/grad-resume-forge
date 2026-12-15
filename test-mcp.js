'use strict';

// ============================================================
//  MCP Server 端到端协议测试（真实 stdio 子进程 JSON-RPC 2.0）
// ============================================================
const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');

let passed = 0;
let failed = 0;

function check(label, cond, detail) {
  if (cond) {
    console.log('✅ PASS:', label);
    passed++;
  } else {
    console.error('❌ FAIL:', label, detail || '');
    failed++;
  }
}

async function main() {
  const serverPath = path.join(__dirname, 'packages', 'mcp-server', 'dist', 'index.js');
  const child = spawn(process.execPath, [serverPath], {
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const key = msg.id === null ? '__null__' : String(msg.id);
      const resolver = pending.get(key);
      if (resolver) {
        pending.delete(key);
        resolver(msg);
      }
    }
  });

  function sendRaw(str, expectId) {
    return new Promise((resolve, reject) => {
      const key = expectId === null ? '__null__' : String(expectId);
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(new Error('MCP response timeout for id=' + key));
      }, 5000);
      pending.set(key, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(str + '\n');
    });
  }

  function rpc(id, method, params) {
    return sendRaw(JSON.stringify({ jsonrpc: '2.0', id, method, params }), id);
  }

  try {
    // 1. initialize 握手
    const init = await rpc(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' }
    });
    check('initialize 返回 protocolVersion 与 serverInfo',
      init.result && init.result.protocolVersion === '2024-11-05' && init.result.serverInfo.name === 'grad-resume-forge-mcp');

    // 2. tools/list
    const list = await rpc(2, 'tools/list', {});
    const toolNames = (list.result && list.result.tools || []).map((t) => t.name);
    check('tools/list 暴露 4 个标准工具',
      toolNames.length === 4 &&
      toolNames.includes('analyze_jd') &&
      toolNames.includes('audit_resume') &&
      toolNames.includes('search_knowledge') &&
      toolNames.includes('rewrite_resume_bullets'),
      toolNames);

    // 3. tools/call: analyze_jd
    const jdRes = await rpc(3, 'tools/call', {
      name: 'analyze_jd',
      arguments: { jdText: '招聘 Java 后端工程师，熟悉 Spring Boot、Redis、MySQL', resumeText: '熟悉 Java 与 Spring Boot' }
    });
    const jdPayload = JSON.parse(jdRes.result.content[0].text);
    check('analyze_jd 返回正确方向与匹配信息',
      jdRes.result.isError === false && jdPayload.domain === 'backend' && typeof jdPayload.score === 'number',
      jdPayload);

    // 4. tools/call: audit_resume
    const auditRes = await rpc(4, 'tools/call', {
      name: 'audit_resume',
      arguments: { text: '具备扎实的编程基础，全面赋能业务增长，参与系统开发' }
    });
    const auditPayload = JSON.parse(auditRes.result.content[0].text);
    check('audit_resume 返回体检分与套话诊断',
      auditRes.result.isError === false && typeof auditPayload.score === 'number' && auditPayload.score < 100,
      auditPayload);

    // 5. tools/call: search_knowledge（验证 topK 真实生效）
    const searchRes = await rpc(5, 'tools/call', {
      name: 'search_knowledge',
      arguments: { query: 'Redis 缓存击穿 穿透', topK: 2 }
    });
    const searchPayload = JSON.parse(searchRes.result.content[0].text);
    check('search_knowledge 命中 BM25 题库条目且遵守 topK=2',
      searchRes.result.isError === false && searchPayload.total === 2 && searchPayload.hits.length === 2,
      searchPayload);

    // 6. tools/call: rewrite_resume_bullets（含非动词开头条目，不得拼出字面量 undefined）
    const rwRes = await rpc(6, 'tools/call', {
      name: 'rewrite_resume_bullets',
      arguments: { bullets: ['参与了订单接口开发，具备扎实的编码能力，QPS 提升 40%', '订单查询接口响应慢，优化后延迟降低 30%'] }
    });
    const rwPayload = JSON.parse(rwRes.result.content[0].text);
    check('rewrite_resume_bullets 去套话、保留数字且不拼出 undefined',
      rwRes.result.isError === false && rwPayload.count === 2 &&
      rwPayload.rewrites[0].rewritten.includes('40%') &&
      rwPayload.rewrites.every((r) => !String(r.rewritten).includes('undefined')),
      rwPayload);

    // 7. 未知工具返回 isError: true
    const badTool = await rpc(7, 'tools/call', { name: 'nonexistent_tool', arguments: {} });
    check('未知工具返回 isError: true', badTool.result && badTool.result.isError === true);

    // 8. 非法 JSON 返回 -32700
    const badJson = await sendRaw('{not-valid-json', null);
    check('非法 JSON 返回 -32700 Parse error', badJson.error && badJson.error.code === -32700);
  } finally {
    child.kill();
  }

  console.log(`\nMCP Server 自测完成: ${passed} passed, ${failed} failed | exitCode = ${failed ? 1 : 0}`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('MCP 测试异常:', err);
  process.exit(1);
});
