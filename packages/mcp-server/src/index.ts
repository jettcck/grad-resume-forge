/**
 * GradResume Forge 标准 MCP Server（JSON-RPC 2.0 over stdio）。
 *
 * 将简历锻造炉的核心能力暴露为标准 Model Context Protocol 工具：
 *   - analyze_jd             : 解析岗位 JD 技能权重、方向与覆盖率
 *   - audit_resume           : 简历文本去 AI 味体检与量化指标检查
 *   - search_knowledge       : BM25 检索面试与笔试题库
 *   - rewrite_resume_bullets : 规则层去套话改写 + 数字保全校验
 *
 * 可直接接入 Cursor / Claude Desktop / Antigravity 等任意 MCP 客户端：
 *   command: "node"
 *   args:    ["packages/mcp-server/dist/index.js"]
 */

import * as path from 'path';
import * as readline from 'readline';

export const PROTOCOL_VERSION = '2024-11-05';
export const SERVER_INFO = {
  name: 'grad-resume-forge-mcp',
  version: '1.16.2'
};

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'analyze_jd',
    description: '解析目标岗位 JD，识别专业方向、硬性/加分技能关键词；若传入简历文本则计算技能覆盖率与缺失项。',
    inputSchema: {
      type: 'object',
      properties: {
        jdText: { type: 'string', description: '岗位 JD 原文' },
        resumeText: { type: 'string', description: '可选：候选人简历文本，用于计算覆盖率' }
      },
      required: ['jdText']
    }
  },
  {
    name: 'audit_resume',
    description: '对简历文本执行去 AI 味体检，识别套话、空洞形容词与量化指标覆盖情况并打分（0-100）。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '待体检的简历段落或条目文本' }
      },
      required: ['text']
    }
  },
  {
    name: 'search_knowledge',
    description: '使用 BM25 算法检索内置技术面试与笔试题库，返回按相关性排序的知识点片段。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词或技术问题' },
        topK: { type: 'number', description: '返回条数（1-10，默认 5）' }
      },
      required: ['query']
    }
  },
  {
    name: 'rewrite_resume_bullets',
    description: '对简历条目执行确定性去套话改写与弱动词强化，严格保全全部量化数字与前后关系。',
    inputSchema: {
      type: 'object',
      properties: {
        bullets: {
          type: 'array',
          items: { type: 'string' },
          description: '待改写的简历条目列表（1-20 条）'
        }
      },
      required: ['bullets']
    }
  }
];

interface EngineModule {
  matchJd: (profile: Record<string, unknown>, jd: string) => Record<string, unknown>;
  auditAiFlavor: (text: string) => Record<string, unknown>;
  rewriteBullet: (text: string, domain?: string, index?: number) => string;
  detectDomain: (text: string) => string;
}

interface RetrievalModule {
  retrieveKnowledge: (query: string, topK?: number) => Promise<{ results?: Array<Record<string, unknown>> }>;
}

function loadEngine(): EngineModule {
  const enginePath = path.resolve(__dirname, '../../../dist/main/resume-engine.js');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require(enginePath) as EngineModule;
}

function loadRetrieval(): RetrievalModule {
  const retrievalPath = path.resolve(__dirname, '../../../dist/main/retrieval.js');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require(retrievalPath) as RetrievalModule;
}

function okContent(payload: unknown) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2)
      }
    ],
    isError: false
  };
}

function errContent(message: string) {
  return {
    content: [{ type: 'text', text: message }],
    isError: true
  };
}

export async function callMcpTool(name: string, args: Record<string, unknown> = {}) {
  if (name === 'analyze_jd') {
    const jdText = typeof args.jdText === 'string' ? args.jdText.trim() : '';
    if (!jdText) return errContent('参数 jdText 不能为空');
    const resumeText = typeof args.resumeText === 'string' ? args.resumeText : '';
    const engine = loadEngine();
    const profile = {
      skills: resumeText,
      summary: resumeText,
      projects: [],
      internships: []
    };
    const match = engine.matchJd(profile, jdText);
    return okContent({
      domain: engine.detectDomain(jdText),
      ...match
    });
  }

  if (name === 'audit_resume') {
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    if (!text) return errContent('参数 text 不能为空');
    const engine = loadEngine();
    return okContent(engine.auditAiFlavor(text));
  }

  if (name === 'search_knowledge') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) return errContent('参数 query 不能为空');
    const rawTopK = typeof args.topK === 'number' ? args.topK : 5;
    const topK = Math.max(1, Math.min(10, Math.floor(rawTopK)));
    const retrieval = loadRetrieval();
    const res = await retrieval.retrieveKnowledge(query, topK);
    const hits = (res && Array.isArray(res.results) ? res.results : []).slice(0, topK);
    return okContent({ query, total: hits.length, hits });
  }

  if (name === 'rewrite_resume_bullets') {
    const bullets = Array.isArray(args.bullets)
      ? args.bullets.filter((b): b is string => typeof b === 'string' && b.trim().length > 0).slice(0, 20)
      : [];
    if (!bullets.length) return errContent('参数 bullets 必须为非空字符串数组');
    const engine = loadEngine();
    const results = bullets.map((original, idx) => {
      const domain = engine.detectDomain(original);
      const rewritten = engine.rewriteBullet(original, domain, idx);
      return {
        id: `b${idx + 1}`,
        original,
        rewritten,
        changed: rewritten !== original
      };
    });
    return okContent({ count: results.length, rewrites: results });
  }

  return errContent(`未知工具：${name}`);
}

export async function handleRpcRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const id = req.id === undefined ? null : req.id;

  // JSON-RPC 通知（无 id）不需要回复
  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO
      }
    };
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === 'tools/call') {
    const params = req.params || {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const toolArgs = (params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments))
      ? (params.arguments as Record<string, unknown>)
      : {};
    if (!toolName) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Missing required parameter: name' }
      };
    }
    try {
      const result = await callMcpTool(toolName, toolArgs);
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { jsonrpc: '2.0', id, result: errContent(msg) };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` }
  };
}

export function startStdioServer(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch (_) {
      const errResp: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' }
      };
      process.stdout.write(JSON.stringify(errResp) + '\n');
      return;
    }
    const resp = await handleRpcRequest(parsed);
    if (resp) {
      process.stdout.write(JSON.stringify(resp) + '\n');
    }
  });
}

if (require.main === module) {
  startStdioServer();
}
