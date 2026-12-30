// The opencode plugin with a mock client and the heuristic backend. Tests run in order: later ones depend on
// what earlier ones reported.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ArkuiSemPlugin } from '../src/opencode.js';
import { jsonServer, ROOT, tempDir } from './helpers.js';

const data = tempDir();
process.env.ARKUI_SEM_DATA_DIR = data;
delete process.env.ARKUI_SEM_USAGE_LOG; // the default path, in the data directory
process.env.ARKUI_SEM_BACKEND = 'heuristic';
process.env.ARKUI_SEM_CONFIG = join(data, 'no-user-config.json'); // ignore any real user config

const prompts: any[] = [];
const client = {
  app: {
    log: async () => undefined,
  },
  session: {
    promptAsync: async (opts: unknown) => {
      prompts.push(opts);
    },
  },
};
const input = {
  client,
  directory: ROOT,
  worktree: ROOT,
  project: {},
  serverUrl: new URL('http://localhost'),
  $: undefined,
  experimental_workspace: { register() {} },
} as any;
const hooks: any = await ArkuiSemPlugin(input);

/** Runs the tool.execute.after hook and returns the tool output it leaves. */
const after = async (tool: string, args: object, sessionID = 's1') => {
  const output = { title: '', output: 'ok', metadata: {} };
  await hooks['tool.execute.after']({ tool, sessionID, callID: 'c', args }, output);
  return output.output;
};
const idle = (sessionID: string) => hooks.event({ event: { type: 'session.idle', properties: { sessionID } } });
const ctx = {
  sessionID: 's1',
  messageID: 'm',
  agent: 'build',
  directory: ROOT,
  worktree: ROOT,
  abort: new AbortController().signal,
  metadata() {},
  ask: async () => {},
};

test('edit on .ets appends new findings and questions to the tool output', async () => {
  const out = await after('edit', { filePath: 'test/fixtures/Feed.ets', oldString: 'a', newString: 'b' });
  assert.match(out, /^ok\n\narkui-sem: 1 finding\(s\), 1 question\(s\)/);
  assert.match(out, /Feed\.items/);
  assert.match(out, /\[R1\?\].*Feed\.lastFetchMs/);
});

test('re-editing the same file reports nothing already reported', async () => {
  assert.equal(await after('edit', { filePath: 'test/fixtures/Feed.ets' }), 'ok');
});

test('non-.ets edits and non-editing tools are ignored', async () => {
  assert.equal(await after('write', { filePath: 'README.md', content: 'x' }), 'ok');
  assert.equal(await after('read', { filePath: 'test/fixtures/Counter.ets' }), 'ok');
});

test('apply_patch: files are taken from the patch headers', async () => {
  const patchText = '*** Begin Patch\n*** Update File: test/fixtures/Ticker.ets\n@@\n-a\n+b\n*** End Patch';
  const out = await after('apply_patch', { patchText });
  assert.match(out, /Ticker emitter\.on:refresh/);
  assert.match(out, /Ticker timer:this\.pollId/);
});

test('session.idle sends one follow-up listing confident findings', async () => {
  await idle('s1');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].path.id, 's1');
  const text = prompts[0].body.parts[0].text;
  assert.match(text, /3 finding\(s\)/);
  assert.doesNotMatch(text, /lastFetchMs/, 'questions never go through the gate');
});

test('the gate does not repeat for the same set of findings', async () => {
  await idle('s1');
  assert.equal(prompts.length, 1);
});

test('idle sessions with no .ets edits are left alone', async () => {
  await idle('other');
  assert.equal(prompts.length, 1);
});

test('arkui_check tool scans a directory', async () => {
  const out = await hooks.tool.arkui_check.execute({ paths: ['test/fixtures'] }, ctx);
  assert.match(out, /6 finding\(s\), 1 question\(s\)/);
  assert.match(out, /NotePage\.ets:\d+ NotePage\.note/);
});

const usageLines = (path: string): any[] =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

test('the usage log records the load, edits, each check with its trigger and session, judge calls and the gate', () => {
  const lines = usageLines(join(data, 'usage.jsonl'));
  assert.equal(lines[0].event, 'load');
  const of = (event: string) => lines.filter((l) => l.event === event);
  assert.deepEqual([...new Set(of('check').map((l) => l.trigger))], ['edit', 'gate', 'tool']);
  assert.deepEqual(
    of('edit').map((l) => l.reported),
    [2, 0, 2],
  );
  assert.deepEqual(
    of('gate').map((l) => l.followup),
    [true, false],
  );
  const [judge] = of('judge');
  assert.equal(judge.session, 's1');
  assert.equal(judge.backend, 'heuristic');
  assert.equal(judge.cached, false);
  assert.ok(judge.sliceChars > 0);
});

test('a check that cannot start is logged as failed', async () => {
  const path = join(data, 'failed.jsonl');
  process.env.ARKUI_SEM_USAGE_LOG = path;
  const broken: any = await ArkuiSemPlugin(input, { backend: 'nope' });
  const args = { filePath: 'test/fixtures/Feed.ets' };
  await broken['tool.execute.after']({ tool: 'edit', sessionID: 's2', callID: 'c', args }, { output: 'ok' });
  const [, check] = usageLines(path);
  assert.equal(check.trigger, 'edit');
  assert.match(check.failed, /Unknown backend "nope"/);
});

test('a follow-up the server rejects is logged as failed, not sent', async () => {
  const path = join(data, 'rejected.jsonl');
  process.env.ARKUI_SEM_USAGE_LOG = path;
  const sent: any[] = [];
  // Like the SDK client with throwOnError: it throws the response body, which is no Error.
  const promptAsync = (opts: unknown) => {
    sent.push(opts);
    return Promise.reject({ name: 'BadRequest' });
  };
  const rejecting: any = await ArkuiSemPlugin({ ...input, client: { ...client, session: { promptAsync } } });
  const args = { filePath: 'test/fixtures/Feed.ets' };
  await rejecting['tool.execute.after']({ tool: 'edit', sessionID: 's3', callID: 'c', args }, { output: 'ok' });
  await rejecting.event({ event: { type: 'session.idle', properties: { sessionID: 's3' } } });
  assert.equal(sent[0].throwOnError, true);
  const gate = usageLines(path).filter((l) => l.event === 'gate');
  assert.equal(gate.length, 1);
  assert.equal(gate[0].followup, false);
  assert.match(gate[0].failed, /BadRequest/);
});

test('a key that the backend echoes in an error is redacted in the usage log', async () => {
  const path = join(data, 'echoed.jsonl');
  process.env.ARKUI_SEM_USAGE_LOG = path;
  const apiKey = 'sk-test-0123456789';
  const { url, requests } = await jsonServer((r) => [401, { error: `invalid key: ${r.auth}` }]);
  // fetch trims the header, so a key pasted with a line break at its end still works.
  const deepseek = { apiKey: `${apiKey}\n`, baseUrl: url };
  const options = { backend: 'deepseek-flash', dataDir: tempDir(), deepseek };
  const denied: any = await ArkuiSemPlugin(input, options);
  const args = { filePath: 'test/fixtures/Feed.ets' };
  await denied['tool.execute.after']({ tool: 'edit', sessionID: 's4', callID: 'c', args }, { output: 'ok' });
  assert.match(requests[0].auth ?? '', new RegExp(apiKey));
  const lines = usageLines(path);
  assert.match(lines.find((l) => l.event === 'judge').error, /invalid key: Bearer \[redacted\]/);
  assert.match(lines.find((l) => l.event === 'check').errors[0], /\[redacted\]/);
  assert.doesNotMatch(readFileSync(path, 'utf8'), new RegExp(apiKey));
});

test('a key option that is no string does not stop the plugin from loading', async () => {
  await ArkuiSemPlugin(input, { backend: 'heuristic', deepseek: { apiKey: false } });
});

test('ARKUI_SEM_USAGE_LOG=off writes no log', async () => {
  process.env.ARKUI_SEM_USAGE_LOG = 'off';
  const dataDir = tempDir();
  await ArkuiSemPlugin(input, { dataDir });
  assert.ok(!existsSync(join(dataDir, 'usage.jsonl')));
});
