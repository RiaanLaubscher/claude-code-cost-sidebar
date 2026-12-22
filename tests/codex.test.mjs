import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { ingest, price, report, scan } from '../codex/usage.mjs'
import { render } from '../codex/terminal.mjs'
import { k, panel } from '../mods/usage-panel/hooks/register.js'

const root = resolve(import.meta.dirname, '..')
const now = new Date(2026, 11, 20, 13).getTime() / 1000
const event = (type, payload, at = now - 120) => ({ type, payload, timestamp: new Date(at * 1000).toISOString() })
const meta = (id = 'session-12345', source = 'cli') => event('session_meta', { id, source, cwd: '/work/project', model_provider: 'openai' })
const context = model => event('turn_context', { model, effort: 'high' })
const usage = { input_tokens: 10000, cached_input_tokens: 9000, output_tokens: 500, reasoning_output_tokens: 400, total_tokens: 10500 }
const limits = {
  primary: { window_minutes: 10080, used_percent: 35, resets_at: now + 3 * 86400 },
  secondary: { window_minutes: 300, used_percent: 20, resets_at: now + 7200 },
  plan_type: 'pro',
}
const reply = (n, at = now - 60) => event('event_msg', {
  type: 'token_count', rate_limits: limits, info: {
    model_context_window: 20000, last_token_usage: usage,
    total_token_usage: Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, n * v])),
  },
}, at)
function session(...events) {
  const s = {}
  for (const e of events) ingest(s, e)
  return s
}
const jsonl = (...events) => events.map(e => JSON.stringify(e) + '\n').join('')
function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'codex-panel-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'sessions/2026/12/20'), { recursive: true })
  mkdirSync(join(home, 'archived_sessions'))
  return home
}

test('standard pricing, long context including cached input, and cache writes', () => {
  assert.equal(price('gpt-6.3-astra', 272000, 0, 1000).cost, 2.216)
  assert.ok(Math.abs(price('gpt-6.3-astra', 300000, 200000, 1000).cost - 1.82) < 1e-9)
  assert.equal(price('gpt-6.2-sol', 100000, 0, 0, 100000).cost, 0.25)
  assert.equal(price('gpt-5.3-codex-2026-01-01', 1000000, 0, 0).cost, 1.75)
  assert.equal(price('unlisted', 1000, 0, 100).cost, null)
  assert.equal(k(100000000), '100M')
})

test('counts only new requests across model switches, compaction and repeated snapshots', () => {
  const s = session(meta(), context('gpt-6.3-astra'), reply(1), reply(1), event('compacted', {}),
    context('gpt-6.2-sol'), reply(2), event('event_msg', { type: 'token_count', info: null, rate_limits: { primary: limits.primary } }, now))
  const d = report([s], s, now)
  assert.equal(s.turns.length, 2)
  assert.ok(Math.abs(d.session.cost - 0.0395) < 1e-9)
  assert.equal(d.session.ctx, 10500)
  assert.equal(d.session.model_effort, 'high')
  assert.equal(d.codex.reasoning, 800)
  assert.equal(d.codex.output, 1000)
  assert.equal(d.codex.compactions, 1)
  assert.equal(d.today.tokens, 21000)
  assert.equal(d.limits[0].key, '7d')
  assert.equal(d.block.active, undefined)
  assert.match(d.table, /Context compacted/)
  assert.deepEqual(Object.keys(d.daily.at(-1).models), ['gpt-6.3-astra', 'gpt-6.2-sol'])
})

test('fork carry-over, cumulative-only records, reset and partial pricing', () => {
  const totalOnly = n => {
    const e = reply(n)
    delete e.payload.info.last_token_usage
    return e
  }
  const s = session(meta(), context('gpt-6.3-astra'), reply(999), totalOnly(1000), totalOnly(1), context('unknown-model'), reply(2))
  assert.deepEqual(s.turns.map(t => t.input), [10000, 10000, 10000, 10000])
  const d = report([s], s, now)
  assert.equal(d.session.cost, null)
  assert.equal(d.today.turns, 3)
  assert.equal(d.today.calls, 4)
  assert.match(render(d, 58, null, false).join('\n'), /No price for unknown-model/)
})

test('active and archived sessions roll up by local day, exclude expired limits and isolate untrusted text', () => {
  const midnight = new Date(2026, 11, 20).getTime() / 1000
  const s = session(meta(), context('gpt-6.3-astra'), reply(1, midnight - 1), reply(2, midnight))
  const other = session(meta('agent', { subagent: {} }), context('gpt-6.2-sol'), reply(1))
  other.archived = true
  const d = report([s, other], s, now)
  assert.equal(d.today.calls, 2)
  assert.equal(d.top.length, 2)
  assert.equal(d.daily.at(-2).cost, s.turns[0].cost)
  assert.equal(d.block.cost, other.turns[0].cost)
  assert.deepEqual(report([s], s, now + 4 * 86400).limits, [])
  assert.deepEqual(d.limits.map(l => l.key), ['5h', '7d'])
  for (const width of [38, 58, 80]) {
    const text = render(d, width, null, false).join('\n')
    assert.doesNotMatch(text, /Claude|Anthropic|25×|\x1b|NaN|undefined/)
    assert.match(text, /Plan Utilisation/)
    assert.match(text, /Prompt cache/)
    assert.match(text, /By model/)
    for (const line of text.split('\n')) assert.ok([...line].length <= width, line)
  }
  s.cwd = 'oops\x1b]52;;injected\x07'
  assert.doesNotMatch(render(report([s], s, now), 58, null).join('\n'), /\x1b\]/)
})

test('incremental reads preserve partial lines, handle malformed rows, truncate and archive', t => {
  const home = sandbox(t)
  const file = join(home, 'sessions/2026/12/20/rollout-a.jsonl')
  const cache = new Map()
  writeFileSync(file, jsonl(meta(), context('gpt-6.3-astra')) + '{token_count}\n' + jsonl(reply(1)).slice(0, -2))
  const first = scan(home, cache)
  assert.equal(first.errors, 1)
  assert.equal(first.sessions[0].turns.length, 0)
  appendFileSync(file, '}\n' + jsonl(reply(2)))
  assert.equal(scan(home, cache).sessions[0].turns.length, 2)
  assert.equal(scan(home, cache).sessions[0].turns.length, 2)
  writeFileSync(file, jsonl(meta(), context('gpt-6.2-sol'), reply(1)))
  assert.equal(scan(home, cache).sessions[0].turns.length, 1)
  renameSync(file, join(home, 'archived_sessions/rollout-a.jsonl'))
  const moved = scan(home, cache)
  assert.equal(moved.sessions.length, 1)
  assert.equal(moved.sessions[0].archived, true)
})

test('Claude rendering retains its header, plan and cache advice', () => {
  const factory = props => props
  const result = JSON.stringify(panel(factory, factory, {
    session: { model: 'Opus', ctx: 100, win: 1000 },
    turns: { turns: Array.from({ length: 6 }, (_, i) => [i, 100, 10, 20, 1, now]) },
  }, 58, now, '', null, [], null, [{ key: '5h', util: 0.5, reset: now + 7200 }]))
  assert.match(result, /◆ Usage/)
  assert.match(result, /25×/)
  assert.match(result, /Plan Utilisation/)
  assert.doesNotMatch(result, /Codex|Prompt cache/)
})

test('iTerm chooses the originating session even when another tab has focus', () => {
  const script = readFileSync(join(root, 'codex/iterm.js'), 'utf8')
  let selected = false
  const side = {}
  const origin = {
    id: () => 'ABCD',
    splitVerticallyWithSameProfile: ({ command }) => { assert.equal(command, 'launch'); return side },
    select: () => { selected = true },
  }
  const app = { windows: () => [{ tabs: () => [{ sessions: () => [{ id: () => 'other' }] }, { sessions: () => [origin] }] }] }
  const run = runInNewContext(script + '\nrun', { Application: () => app })
  assert.throws(() => run(['missing', 'launch']), /originating/)
  run(['abcd', 'launch'])
  assert.ok(selected)
  assert.equal(side.columns, 58)
})

test('install and launch pass Codex arguments only to Codex, with a separate tmux pane', t => {
  const home = sandbox(t)
  const bin = join(home, '.local/bin')
  const env = { ...process.env, HOME: home, CODEX_HOME: home, TMUX: 'mock', PATH: bin + ':' + process.env.PATH }
  const options = { env, cwd: root, encoding: 'utf8' }
  for (let i = 0; i < 2; i++) execFileSync('bash', ['deploy.sh', 'codex'], options)
  const file = join(home, 'sessions/rollout-test.jsonl')
  writeFileSync(file, jsonl(meta(), context('gpt-6.3-astra'), reply(1)))
  writeFileSync(join(home, 'sessions/rollout-child.jsonl'), jsonl(meta('child', { subagent: {} })))
  const snapshot = execFileSync('codex-panel', ['--once'], options)
  assert.match(snapshot, /\*12345/)
  assert.match(snapshot, /gpt-6.3-astra/)
  for (const name of ['tmux', 'codex']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/' + name + '"\n', { mode: 0o755 })
  }
  execFileSync('codex-panel', ['-C', '/tmp/a b', 'private prompt'], options)
  assert.equal(readFileSync(join(home, 'codex'), 'utf8'), '-C\n/tmp/a b\nprivate prompt\n')
  const split = readFileSync(join(home, 'tmux'), 'utf8')
  assert.match(split, /split-window\n-dh\n-l\n58/)
  assert.doesNotMatch(split, /private prompt/)
  const target = JSON.parse(Buffer.from(split.trim().split('\n').at(-1), 'base64url'))
  assert.equal(target.cwd, '/tmp/a b')
  assert.equal(target.home, home)
})

test('follow attaches to codex-tui sessions tagged vscode and skips newer editor and subagent sessions', t => {
  const home = sandbox(t)
  const target = { home, cwd: '/work/project', since: (now - 150) * 1000, pid: process.pid }
  const write = (id, source, originator, thread_source) => {
    const record = meta(id, source)
    Object.assign(record.payload, { originator, thread_source })
    writeFileSync(join(home, 'sessions', 'rollout-' + id + '.jsonl'), jsonl(record, context('gpt-6.3-astra'), reply(1)))
  }
  write('tui-12345', 'vscode', 'codex-tui', 'user')
  write('editor', 'vscode', 'codex_vscode', 'user')
  write('child', { subagent: {} }, 'codex-tui', 'subagent')
  const encoded = Buffer.from(JSON.stringify(target)).toString('base64url')
  const output = execFileSync(process.execPath, [join(root, 'codex/main.mjs'), '--follow', encoded], { encoding: 'utf8' })
  assert.match(output, /Session: +\*12345/)
  assert.match(output, /gpt-6.3-astra/)
})

test('selected model and effort update during a turn without repricing replies or counting delayed snapshots', t => {
  const home = sandbox(t)
  const file = join(home, 'sessions/rollout-selection.jsonl')
  const cache = new Map()
  const settings = event('event_msg', {
    type: 'thread_settings_applied',
    thread_settings: { model: 'gpt-6.3-astra', reasoning_effort: 'high' },
  })
  const recorded = (model, n) => event('token_usage_record', {
    model, usage, thread_token_usage: reply(n).payload.info.total_token_usage,
  }, now - 60)
  const sol = context('gpt-6.2-sol')
  sol.payload.effort = 'medium'
  writeFileSync(file, jsonl(meta(), sol, recorded('gpt-6.2-sol', 1), reply(1)))
  const read = () => {
    const { sessions } = scan(home, cache)
    return report(sessions, sessions[0], now)
  }
  assert.equal(read().session.model, 'gpt-6.2-sol')
  appendFileSync(file, jsonl(settings, recorded('gpt-6.2-sol', 2), reply(2)))
  const d = read()
  assert.equal(d.session.model, 'gpt-6.3-astra')
  assert.equal(d.session.model_effort, 'high')
  assert.ok(Math.abs(d.session.cost - 0.0158) < 1e-9)
  const text = render(d, 58, null, false).join('\n')
  assert.match(text, /gpt-6.3-astra \(high\)/)
  assert.match(text, /Last reply.*gpt-6.2-sol/)
  appendFileSync(file, jsonl(recorded('gpt-6.3-astra', 3), reply(2), reply(3)))
  const updated = read()
  assert.equal(updated.today.calls, 3)
  assert.ok(Math.abs(updated.session.cost - 0.0474) < 1e-9)
  assert.doesNotMatch(render(updated, 58, null, false).join('\n'), /Last reply/)
})

test('the rlock card shows each machine, asks the PC through rlock, and says when the PC is offline', t => {
  const home = sandbox(t)
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(home, '.config/rlock'), { recursive: true })
  writeFileSync(join(home, 'sessions/rollout-test.jsonl'), jsonl(meta(), context('gpt-6.3-astra'), reply(1)))
  writeFileSync(join(home, '.config/rlock/remote.json'), '{"host":"test-build-pc"}')
  const pc = JSON.stringify([{ resource: 'test-build-pc / heavy', queue: [], light: [],
    holder: { project: 'shop-api', worktree: '42-checkout', command: '/work/logs/42/run-all.sh', since: new Date().toISOString() } }])
  const mac = '[{"resource":"heavy","queue":[],"light":[]}]'
  const script = onPc => '#!/bin/sh\ncase "$*" in *-pc*) ' + onPc + ' ;; *) echo \'' + mac + '\' ;; esac\n'
  const once = () => execFileSync(process.execPath, [join(root, 'codex/main.mjs'), '--once'], { env: { ...process.env, HOME: home, CODEX_HOME: home }, encoding: 'utf8' })
  writeFileSync(join(bin, 'rlock'), script("echo '" + pc + "'"), { mode: 0o755 })
  const busy = once()
  assert.match(busy, /Mac  free/)
  assert.match(busy, /PC   busy[^]*▶ shop-api\/42-checkout[^]*  run-all\.sh/)
  writeFileSync(join(bin, 'rlock'), script('exit 1'), { mode: 0o755 })
  const offline = once()
  assert.match(offline, /Mac  free/)
  assert.match(offline, /PC   offline/)
  rmSync(join(home, '.config/rlock/remote.json'))
  const alone = once()
  assert.match(alone, /rlock  all free/)
  assert.doesNotMatch(alone, /PC   /)
})
