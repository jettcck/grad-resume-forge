'use strict';

// ============================================================
//  地图瓦片代理回归测试
//
//  这是本轮唯一新增的「能主动联网」的组件，所以重点不是「能不能取到瓦片」，
//  而是**不能取到什么**：
//    - 不能取 http://（明文）
//    - 不能取内网 / 回环 / 链路本地（含云元数据 169.254.169.254）
//    - 不能靠 302 跳转绕过上面两条（每一跳都要重新校验）
//    - 不能把非图片内容当瓦片塞给渲染层
//    - 不能无限缓存/无限体积
//  为了不依赖真实网络，全部用注入的 fetchImpl 跑。
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require(path.join(__dirname, 'dist/main/tile-proxy'));

let pass = 0, failCnt = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log('✅ PASS:', msg); }
  else { failCnt++; console.log('❌ FAIL:', msg); process.exitCode = 1; }
}

// ---------- 1) 内网/回环拦截 ----------
const BLOCKED = ['localhost', '127.0.0.1', '127.1.2.3', '0.0.0.0', '10.0.0.5', '172.16.0.1', '172.31.255.254',
  '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.1', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1',
  '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', 'foo.local', 'x.internal', ''];
BLOCKED.forEach((h) => assert(T.isBlockedHost(h) === true, '拦截内网/保留主机：' + (h || '(空)')));
const ALLOWED = ['tile.openstreetmap.org', 'webrd01.is.autonavi.com', 'a.tile.example.com', '8.8.8.8', '1.1.1.1'];
ALLOWED.forEach((h) => assert(T.isBlockedHost(h) === false, '放行公网主机：' + h));
assert(T.isBlockedHost('172.15.0.1') === false && T.isBlockedHost('172.32.0.1') === false, '172.16/12 边界外不误拦');

// ---------- 2) 模板校验 ----------
assert(T.validateTemplate('https://tile.openstreetmap.org/{z}/{x}/{y}.png') === null, '合法 https 模板通过');
assert(/https/.test(T.validateTemplate('http://tile.openstreetmap.org/{z}/{x}/{y}.png')), '拒绝 http 模板');
assert(/内网|本机/.test(T.validateTemplate('https://127.0.0.1/{z}/{x}/{y}.png')), '拒绝指向本机的模板');
assert(/内网|本机/.test(T.validateTemplate('https://[::ffff:127.0.0.1]/{z}/{x}/{y}.png')), '拒绝 IPv6 映射回环地址模板（防 Node URL 十六进制绕过）');
assert(/内网|本机/.test(T.validateTemplate('https://[::ffff:169.254.169.254]/{z}/{x}/{y}.png')), '拒绝 IPv6 映射云元数据地址模板');
assert(/内网|本机/.test(T.validateTemplate('https://192.168.1.10/tiles/{z}/{x}/{y}.png')), '拒绝指向内网的模板');
assert(/缺少占位符/.test(T.validateTemplate('https://tile.example.com/{z}/{x}.png')), '缺 {y} 占位符被拒');
assert(/缺少占位符/.test(T.validateTemplate('这不是网址')), '缺占位符时先报缺占位符（检查顺序明确，不误导）');
assert(/合法/.test(T.validateTemplate('随便一段带占位符但不是网址{z}{x}{y}')), '带占位符但不是合法 URL 时被拒');
assert(T.validateTemplate('https://t.example.com/t?z={z}&x={x}&y={y}&key=abc') === null, '带查询参数的模板可用（自建服务常见）');

// ---------- 3) 瓦片坐标范围 ----------
assert(T.validateTileCoords(0, 0, 0) === null, 'z=0 的 (0,0) 合法');
assert(T.validateTileCoords(2, 3, 3) === null, 'z=2 的 (3,3) 合法（上界）');
assert(/超范围/.test(T.validateTileCoords(2, 4, 0)), 'z=2 时 x=4 越界被拒');
assert(/超范围/.test(T.validateTileCoords(-1, 0, 0)), '负的 z 被拒');
assert(/整数/.test(T.validateTileCoords(1.5, 0, 0)), '非整数被拒');
assert(/缩放级别/.test(T.validateTileCoords(19, 0, 0, 18)), '超过该源 maxZoom 被拒');
assert(/整数/.test(T.validateTileCoords('a', 0, 0)), '字符串坐标被拒（IPC 来的东西不能信）');

// ---------- 4) URL 组装 ----------
const tencent = T.BUILTIN_TILE_SOURCES.find((s) => s.id === 'tencent');
const amap = T.BUILTIN_TILE_SOURCES.find((s) => s.id === 'amap');
const osm = tencent;
const u1 = T.buildTileUrl(tencent, 12, 3400, 1600);
assert(/\{z\}|\{x\}|\{y\}|\{s\}/.test(u1) === false && u1.indexOf('z=12') > 0 && u1.indexOf('x=3400') > 0 && u1.indexOf('y=2495') > 0,
  '腾讯模板占位符全部替换且 Y 轴按 TMS 反转（4096-1-1600=2495，实得 ' + u1.slice(0, 100) + '…）');
assert(/rt[0-3]\.map\.gtimg\.com/.test(u1), '腾讯地图子域被替换');
assert(!!amap, '内置源里有高德（备选；腾讯连不上时切它）');
const u2 = T.buildTileUrl(amap, 12, 3400, 1600);
assert(/webrd(01|02|03|04)\.is\.autonavi\.com/.test(u2) && u2.indexOf('x=3400') > 0 && u2.indexOf('style=8') > 0,
  '高德模板全部占位符都被替换（实得 ' + u2.slice(0, 100) + '…）');

// ---------- 4b) 魔数嗅探（content-type 不可信，按字节判） ----------
assert(T.sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])) === 'image/png', '识别 PNG 魔数');
assert(T.sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3])) === 'image/jpeg', '识别 JPEG 魔数（腾讯瓦片的实际格式）');
assert(T.sniffImageMime(Buffer.from('GIF89a.......')) === 'image/gif', '识别 GIF 魔数');
assert(T.sniffImageMime(Buffer.from('RIFF????WEBP')) === 'image/webp', '识别 WebP 魔数');
assert(T.sniffImageMime(Buffer.from('BM..............')) === 'image/bmp', '识别 BMP 魔数');
assert(T.sniffImageMime(Buffer.from('<!doctype htm')) === null, 'HTML 不是图片');
assert(T.sniffImageMime(Buffer.from('{"code":0}xx')) === null, 'JSON 不是图片');
assert(T.sniffImageMime(Buffer.alloc(4)) === null, '过短缓冲不误判');

// ---------- 5) 抓取行为（注入 fetch）----------
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grf-tiles-'));
const mkResp = (opts) => ({
  ok: opts.ok !== false,
  status: opts.status || 200,
  headers: { get: (k) => (opts.headers || {})[k.toLowerCase()] || null },
  arrayBuffer: async () => opts.body || PNG
});

function countingFetch(resp) {
  const calls = [];
  const impl = async (url) => { calls.push(url); return typeof resp === 'function' ? resp(url, calls.length) : resp; };
  impl.calls = calls;
  return impl;
}

(async () => {
  // 正常取回 + 落缓存
  const f1 = countingFetch(mkResp({ headers: { 'content-type': 'image/png' } }));
  const r1 = await T.fetchTile({ source: osm, z: 10, x: 843, y: 388, cacheDir, fetchImpl: f1 });
  assert(r1.ok && r1.dataUrl.indexOf('data:image/png;base64,') === 0 && r1.cached === false, '首次请求成功并返回 data: URL');
  assert(f1.calls.length === 1, '首次请求只发一次网络请求');

  // 第二次命中缓存，不再联网
  const f2 = countingFetch(mkResp({ headers: { 'content-type': 'image/png' } }));
  const r2 = await T.fetchTile({ source: osm, z: 10, x: 843, y: 388, cacheDir, fetchImpl: f2 });
  assert(r2.ok && r2.cached === true && f2.calls.length === 0, '同一瓦片第二次直接命中磁盘缓存（0 次网络请求）');
  assert(T.tileCacheStats(cacheDir).files === 1, '缓存里确实落了 1 个文件');

  // 非图片内容（bytes 就不是图片，header 也如实标了 text/html）
  const HTML = Buffer.from('<!doctype html><html><body>login required</body></html>');
  const f3 = countingFetch(mkResp({ headers: { 'content-type': 'text/html' }, body: HTML }));
  const r3 = await T.fetchTile({ source: osm, z: 11, x: 1, y: 1, cacheDir, fetchImpl: f3 });
  assert(r3.ok === false && /不是图片/.test(r3.error), '非图片内容被拒（防止把登录页/JSON 当瓦片）');

  // 腾讯实测案例：header 标 application/octet-stream，内容是合法 JPEG → 必须收
  // （老实现只认 content-type，把这种真瓦片全拒了，界面一片黑）
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x03]);
  const fTencent = countingFetch(mkResp({ headers: { 'content-type': 'application/octet-stream' }, body: JPEG }));
  const rTencent = await T.fetchTile({ source: osm, z: 11, x: 18, y: 18, cacheDir, fetchImpl: fTencent });
  assert(rTencent.ok === true && rTencent.dataUrl.indexOf('data:image/jpeg;base64,') === 0,
    '腾讯式 octet-stream + JPEG 字节被正确收下（data URL 用嗅探出的 image/jpeg）');
  const rTencentCached = await T.fetchTile({ source: osm, z: 11, x: 18, y: 18, cacheDir, fetchImpl: countingFetch(mkResp({})) });
  assert(rTencentCached.ok === true && rTencentCached.cached === true
    && rTencentCached.dataUrl.indexOf('data:image/jpeg;base64,') === 0,
    '缓存的 octet-stream 瓦片读回来仍是 image/jpeg（按魔数判定）');

  // header 谎报 image/* 但字节不是图片 → 拒（防内网 JSON/HTML 被当瓦片）
  const fLie = countingFetch(mkResp({ headers: { 'content-type': 'image/png' }, body: HTML }));
  const rLie = await T.fetchTile({ source: osm, z: 11, x: 9, y: 9, cacheDir, fetchImpl: fLie });
  assert(rLie.ok === false && /不是图片/.test(rLie.error), 'header 谎报 image/* 也会被字节识破');

  // 超大瓦片
  const f4 = countingFetch(mkResp({ headers: { 'content-type': 'image/png' }, body: Buffer.alloc(T.MAX_TILE_BYTES + 1, 1) }));
  const r4 = await T.fetchTile({ source: osm, z: 11, x: 2, y: 2, cacheDir, fetchImpl: f4 });
  assert(r4.ok === false && /过大/.test(r4.error), '超过体积上限的瓦片被拒');

  // HTTP 状态码
  const f5 = countingFetch(mkResp({ ok: false, status: 429, headers: {} }));
  const r5 = await T.fetchTile({ source: osm, z: 11, x: 3, y: 3, cacheDir, fetchImpl: f5 });
  assert(r5.ok === false && /429/.test(r5.error), '上游限流时如实报错（不静默返回空白图）');

  // 跳转到内网：必须拦下（这是本项目最该守住的一条）
  const f6 = countingFetch(mkResp({ status: 302, ok: false, headers: { location: 'https://169.254.169.254/latest/meta-data/' } }));
  const r6 = await T.fetchTile({ source: osm, z: 11, x: 4, y: 4, cacheDir, fetchImpl: f6 });
  assert(r6.ok === false && /内网|本机/.test(r6.error), '302 跳到云元数据地址被拦下（实得：' + r6.error + '）');

  // 跳转到 http：也必须拦下
  const f7 = countingFetch(mkResp({ status: 301, ok: false, headers: { location: 'http://tile.openstreetmap.org/11/5/5.png' } }));
  const r7 = await T.fetchTile({ source: osm, z: 11, x: 5, y: 5, cacheDir, fetchImpl: f7 });
  assert(r7.ok === false && /https/.test(r7.error), '302/301 降到 http 被拦下（实得：' + r7.error + '）');

  // 正常的同域跳转应当放行
  const f8 = countingFetch((url, n) => (n === 1
    ? mkResp({ status: 302, ok: false, headers: { location: 'https://tile.openstreetmap.org/11/6/6.png' } })
    : mkResp({ headers: { 'content-type': 'image/png' } })));
  const r8 = await T.fetchTile({ source: osm, z: 11, x: 6, y: 6, cacheDir, fetchImpl: f8 });
  assert(r8.ok === true && f8.calls.length === 2, '正常的 https 同域跳转可以跟随（2 次请求）');

  // 跳转次数上限
  const f9 = countingFetch(mkResp({ status: 302, ok: false, headers: { location: 'https://tile.openstreetmap.org/loop.png' } }));
  const r9 = await T.fetchTile({ source: osm, z: 11, x: 7, y: 7, cacheDir, fetchImpl: f9 });
  assert(r9.ok === false && /跳转次数/.test(r9.error), '无限跳转被打断（实得：' + r9.error + '）');

  // 超时
  const hang = async (url, init) => new Promise((_res, rej) => {
    init.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); });
  });
  const r10 = await T.fetchTile({ source: osm, z: 11, x: 8, y: 8, cacheDir, fetchImpl: hang, timeoutMs: 60 });
  assert(r10.ok === false && /超时/.test(r10.error), '上游不响应时按时超时（实得：' + r10.error + '）');

  // 自定义模板也要过同一套校验
  const bad = T.validateTemplate('https://10.0.0.1/{z}/{x}/{y}.png');
  assert(bad !== null, '自定义模板指向内网直接不给保存');

  // DNS 解析指向内网必须拦下（防 DNS 重绑定 / nip.io）
  const fDns = countingFetch(mkResp({ headers: { 'content-type': 'image/png' } }));
  const rDns = await T.fetchTile({
    source: osm, z: 11, x: 10, y: 10, cacheDir,
    fetchImpl: fDns,
    lookupImpl: async () => [{ address: '127.0.0.1' }]
  });
  assert(rDns.ok === false && /内网|本机/.test(rDns.error) && fDns.calls.length === 0,
    'DNS 解析到内网 IP 时在发请求前直接拦截（实得：' + rDns.error + '）');

  // 自定义瓦片源更换 URL 后不能命中旧源缓存
  const customA = { id: 'custom', name: 'A', datum: 'wgs84', url: 'https://a.example.com/{z}/{x}/{y}.png', attribution: 'A', maxZoom: 19 };
  const customB = { id: 'custom', name: 'B', datum: 'wgs84', url: 'https://b.example.com/{z}/{x}/{y}.png', attribution: 'B', maxZoom: 19 };
  const fCustA = countingFetch(mkResp({ headers: { 'content-type': 'image/png' } }));
  const fCustB = countingFetch(mkResp({ headers: { 'content-type': 'image/jpeg' }, body: JPEG }));
  const rCustA = await T.fetchTile({ source: customA, z: 10, x: 1, y: 1, cacheDir, fetchImpl: fCustA });
  const rCustB = await T.fetchTile({ source: customB, z: 10, x: 1, y: 1, cacheDir, fetchImpl: fCustB });
  assert(rCustA.ok && rCustB.ok && rCustB.cached === false && fCustB.calls.length === 1,
    '自定义源更换 URL 后不会误命中旧源缓存');

  // 清缓存
  const before = T.tileCacheStats(cacheDir).files;
  const cleared = T.clearTileCache(cacheDir);
  assert(cleared === before && T.tileCacheStats(cacheDir).files === 0, '清空瓦片缓存可用（清掉 ' + cleared + ' 个）');

  try { fs.rmSync(cacheDir, { recursive: true, force: true }); } catch (_) { /* 忽略 */ }
  console.log('\n地图瓦片代理自测完成:', pass, 'passed,', failCnt, 'failed | exitCode =', process.exitCode || 0);
})();
