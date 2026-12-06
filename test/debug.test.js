'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DebugManager, urlRegexFor, formatValue } = require('../src/main/debug');

test('中斷點網址比對', () => {
  const re = new RegExp(urlRegexFor('/tmp/a b/app.js'));
  assert.ok(re.test('file:///tmp/a%20b/app.js'));
  assert.ok(re.test('/tmp/a b/app.js'));
  assert.ok(new RegExp(urlRegexFor('/tmp/中文.js')).test('file:///tmp/%E4%B8%AD%E6%96%87.js'));
  assert.ok(!re.test('file:///tmp/a b/app.jsx'));
  assert.strictEqual(formatValue({ type: 'string', value: '中文' }), '"中文"');
  assert.strictEqual(formatValue({ type: 'object', subtype: 'null' }), 'null');
  assert.strictEqual(
    formatValue({ type: 'object', subtype: 'array', description: 'Array(2)', preview: { subtype: 'array', properties: [{ name: '0', type: 'number', value: '1' }, { name: '1', type: 'string', value: 'x' }] } }),
    'Array(2) [1, "x"]'
  );
});

function waitFor(events, pred, ms = 10000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const e = events.find(pred);
      if (e) {
        clearInterval(iv);
        resolve(e);
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        reject(new Error('等待事件逾時：' + events.map((x) => x.type).join(',')));
      }
    }, 20);
  });
}

test('Node.js 偵錯：中斷點、變數、逐步、運算式、結束', { timeout: 30000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-dbg-'));
  const file = path.join(dir, '程式.js');
  fs.writeFileSync(
    file,
    [
      "const name = '小明';", // 1
      'function add(a, b) {', // 2
      '  const sum = a + b;', // 3
      '  return sum;', // 4
      '}', // 5
      'const list = [1, 2, 3];', // 6
      'const total = add(list[0], 41);', // 7
      "console.log('結果', total, name);", // 8
      '',
    ].join('\n')
  );
  const events = [];
  const mgr = new DebugManager({ send: (_c, e) => events.push(e), userData: dir, getSettings: () => ({}) });
  t.after(() => mgr.stop());
  const r = await mgr.start({ type: 'node', program: file, cwd: dir }, [{ path: file, breakpoints: [{ line: 3 }, { line: 8, condition: 'total === 999' }] }], ['uncaught']);
  assert.strictEqual(r.verified[0].breakpoints.length, 2);

  const stop = await waitFor(events, (e) => e.type === 'stopped');
  assert.strictEqual(stop.body.reason, 'breakpoint');
  const st = await mgr.request('stackTrace', { threadId: 1 });
  assert.strictEqual(st.stackFrames[0].name, 'add');
  assert.strictEqual(st.stackFrames[0].line, 3);
  assert.strictEqual(path.basename(st.stackFrames[0].source.path), '程式.js');
  const scopes = await mgr.request('scopes', { frameId: st.stackFrames[0].id });
  assert.strictEqual(scopes.scopes[0].name, '區域變數');
  const vars = await mgr.request('variables', { variablesReference: scopes.scopes[0].variablesReference });
  const byName = Object.fromEntries(vars.variables.map((v) => [v.name, v.value]));
  assert.strictEqual(byName.a, '1');
  assert.strictEqual(byName.b, '41');
  assert.strictEqual(byName.this, 'global');

  const ev = await mgr.request('evaluate', { expression: 'a * 10 + b', frameId: st.stackFrames[0].id, context: 'watch' });
  assert.strictEqual(ev.result, '51');
  await assert.rejects(() => mgr.request('evaluate', { expression: 'nope.x', frameId: 1, context: 'repl' }), /nope/);

  // 逐步：下一行
  events.length = 0;
  await mgr.request('next', { threadId: 1 });
  const s2 = await waitFor(events, (e) => e.type === 'stopped');
  assert.strictEqual(s2.body.reason, 'step');
  const st2 = await mgr.request('stackTrace', { threadId: 1 });
  assert.strictEqual(st2.stackFrames[0].line, 4);
  // 外層的陣列變數
  const outer = await mgr.request('scopes', { frameId: st2.stackFrames[1].id });
  const allScopes = [];
  for (const sc of outer.scopes.filter((s) => !s.expensive)) allScopes.push(...(await mgr.request('variables', { variablesReference: sc.variablesReference })).variables);
  const listVar = allScopes.find((v) => v.name === 'list');
  assert.ok(listVar && listVar.value.includes('[1, 2, 3]'), JSON.stringify(listVar));
  const items = await mgr.request('variables', { variablesReference: listVar.variablesReference });
  assert.deepStrictEqual(items.variables.filter((v) => /^\d$/.test(v.name)).map((v) => v.value), ['1', '2', '3']);

  // 繼續：條件中斷點不成立 → 直接執行完畢
  events.length = 0;
  await mgr.request('continue', { threadId: 1 });
  await waitFor(events, (e) => e.type === 'terminated');
  const out = events.filter((e) => e.type === 'output').map((e) => e.body.output).join('');
  assert.match(out, /結果 42 小明/);
  assert.ok(!/Debugger listening/.test(out));
  const exited = events.find((e) => e.type === 'exited');
  assert.strictEqual(exited.body.exitCode, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Node.js 偵錯：未處理的例外狀況會停下來', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-dbg-'));
  const file = path.join(dir, 'boom.js');
  fs.writeFileSync(file, "function f() { throw new Error('壞掉了'); }\nf();\n");
  const events = [];
  const mgr = new DebugManager({ send: (_c, e) => events.push(e), userData: dir, getSettings: () => ({}) });
  await mgr.start({ type: 'node', program: file, cwd: dir }, [], ['uncaught']);
  const stop = await waitFor(events, (e) => e.type === 'stopped');
  assert.strictEqual(stop.body.reason, 'exception');
  assert.match(stop.body.text, /壞掉了/);
  mgr.stop();
  await waitFor(events, (e) => e.type === 'terminated');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('外部偵錯配接器（模擬 netcoredbg）：DAP 流程', { timeout: 20000, skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-dap-'));
  const exe = path.join(dir, 'netcoredbg');
  fs.writeFileSync(
    exe,
    `#!/usr/bin/env node
let buf = Buffer.alloc(0); let seq = 0; const log = [];
const send = (m) => { m.seq = ++seq; const b = Buffer.from(JSON.stringify(m)); process.stdout.write('Content-Length: ' + b.length + '\\r\\n\\r\\n'); process.stdout.write(b); };
const reply = (r, body) => send({ type: 'response', request_seq: r.seq, command: r.command, success: true, body });
process.stdin.on('data', (c) => { buf = Buffer.concat([buf, c]); for (;;) { const he = buf.indexOf('\\r\\n\\r\\n'); if (he < 0) return; const len = +/Content-Length: (\\d+)/.exec(buf.subarray(0, he).toString())[1]; if (buf.length < he + 4 + len) return; const r = JSON.parse(buf.subarray(he + 4, he + 4 + len)); buf = buf.subarray(he + 4 + len); handle(r); } });
function handle(r) {
  log.push(r.command);
  switch (r.command) {
    case 'initialize': reply(r, { supportsConfigurationDoneRequest: true, exceptionBreakpointFilters: [{ filter: 'user-unhandled', label: 'x' }] }); break;
    case 'launch': if (r.arguments.program !== 'dotnet' || !r.arguments.args[0].endsWith('App.dll')) { send({ type: 'response', request_seq: r.seq, command: 'launch', success: false, message: 'bad launch' }); break; } send({ type: 'event', event: 'initialized', body: {} }); reply(r, {}); break;
    case 'setBreakpoints': reply(r, { breakpoints: r.arguments.breakpoints.map((b, i) => ({ id: i + 1, verified: true, line: b.line })) }); break;
    case 'setExceptionBreakpoints': reply(r, {}); break;
    case 'configurationDone': reply(r, {}); setTimeout(() => { send({ type: 'event', event: 'output', body: { category: 'stdout', output: '哈囉\\n' } }); send({ type: 'event', event: 'stopped', body: { reason: 'breakpoint', threadId: 7 } }); }, 50); break;
    case 'threads': reply(r, { threads: [{ id: 7, name: 'Main Thread' }] }); break;
    case 'stackTrace': reply(r, { stackFrames: [{ id: 1000, name: 'App.Program.Main()', line: 5, column: 9, source: { path: '/x/Program.vb' } }] }); break;
    case 'disconnect': reply(r, {}); send({ type: 'event', event: 'terminated', body: { order: log.join(',') } }); setTimeout(() => process.exit(0), 50); break;
    default: send({ type: 'response', request_seq: r.seq, command: r.command, success: false, message: 'unknown' });
  }
}
`
  );
  fs.chmodSync(exe, 0o755);
  const events = [];
  const mgr = new DebugManager({ send: (_c, e) => events.push(e), userData: dir, getSettings: () => ({ netcoredbgPath: exe }) });
  t.after(() => mgr.stop());
  const r = await mgr.start({ type: 'coreclr', program: '/x/bin/Debug/net8.0/App.dll', cwd: dir }, [{ path: '/x/Program.vb', breakpoints: [{ line: 5 }] }], ['user-unhandled']);
  assert.strictEqual(r.verified[0].breakpoints[0].verified, true);
  const stop = await waitFor(events, (e) => e.type === 'stopped');
  assert.strictEqual(stop.body.threadId, 7);
  assert.ok(events.some((e) => e.type === 'output' && e.body.output === '哈囉\n'));
  const st = await mgr.request('stackTrace', { threadId: 7 });
  assert.strictEqual(st.stackFrames[0].name, 'App.Program.Main()');
  await assert.rejects(() => mgr.request('bogus', {}), /unknown/);
  mgr.stop();
  await waitFor(events, (e) => e.type === 'terminated');
  fs.rmSync(dir, { recursive: true, force: true });
});
