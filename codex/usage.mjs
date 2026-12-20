import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { k, money } from '../mods/usage-panel/hooks/register.js'

const prices = new Map(Object.entries({
  'gpt-6.3-astra': [8, 0.4, 40, 10],
  'gpt-6.2-astra': [8, 0.4, 40, 10],
  'gpt-6.2-sol': [2, 0.1, 10, 2.5],
  'gpt-6.1-sol': [2, 0.1, 10, 2.5],
  'gpt-6.1-terra': [1, 0.05, 5, 1.25],
  'gpt-6-astra': [10, 1, 50, 12.5],
  'gpt-6-sol': [2, 0.2, 10, 2.5],
  'gpt-6-luna': [0.1, 0.01, 0.5, 0.125],
  'gpt-5.6-sol': [5, 0.5, 30, 6.25],
  'gpt-5.6-terra': [2, 0.2, 12, 2.5],
  'gpt-5.6-luna': [0.2, 0.02, 1.2, 0.25],
  'gpt-5.5': [5, 0.5, 30, null],
  'gpt-5.5-pro': [30, 30, 180, null],
  'gpt-5.4': [2.5, 0.25, 15, null],
  'gpt-5.4-pro': [30, 30, 180, null],
  'gpt-5.4-mini': [0.75, 0.075, 4.5],
  'gpt-5.4-nano': [0.2, 0.02, 1.25],
  'gpt-5.3-codex': [1.75, 0.175, 14],
  'gpt-5.2-codex': [1.75, 0.175, 14],
  'gpt-5.2': [1.75, 0.175, 14],
  'gpt-5.1-codex-max': [1.25, 0.125, 10],
  'gpt-5.1-codex-mini': [0.25, 0.025, 2],
  'gpt-5.1-codex': [1.25, 0.125, 10],
  'gpt-5.1': [1.25, 0.125, 10],
  'gpt-5-codex': [1.25, 0.125, 10],
  'gpt-5': [1.25, 0.125, 10],
  'gpt-5-mini': [0.25, 0.025, 2],
  'gpt-5-nano': [0.05, 0.005, 0.4],
}))

export function price(model, input, cached, output, written = 0) {
  const rates = prices.get(model.replace(/-\d{4}-\d\d-\d\d$/, ''))
  if (!rates) return { cost: null, saved: 0 }
  const [fresh, read, reply, write] = rates
  const long = input > 272000 && rates.length === 4
  const saved = cached * (fresh - read) * (long ? 2 : 1) / 1e6
  const prompt = (input - written) * fresh + written * (write ?? fresh)
  return { cost: (prompt * (long ? 2 : 1) + output * reply * (long ? 1.5 : 1)) / 1e6 - saved, saved }
}

const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '')
const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0
const usageKeys = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'cache_write_input_tokens']

export function ingest(s, record) {
  const { type, timestamp, payload: p } = record ?? {}
  const at = Date.parse(timestamp) / 1000
  if (!Number.isFinite(at) || !p) return
  if (type === 'session_meta' && !s.sid) {
    s.sid = clean(p.id || p.session_id)
    s.cwd = clean(p.cwd)
    const tui = p.source === 'vscode' && p.originator === 'codex-tui'
    s.terminal = p.thread_source !== 'subagent' && (!p.source || p.source === 'cli' || tui)
    s.provider = clean(p.model_provider)
    s.account = p.creator_account_id
    s.version = clean(p.cli_version)
    s.started = at
    s.win = count(p.context_window)
    s.fork = !!p.forked_from_id
    s.turns = []
  }
  if (!s.sid) return
  if (type === 'event_msg' && p.type === 'thread_settings_applied' && p.thread_settings) {
    const settings = p.thread_settings
    s.selectedModel = clean(settings.model || settings.collaboration_mode?.settings?.model)
    s.selectedEffort = clean(settings.reasoning_effort || settings.collaboration_mode?.settings?.reasoning_effort)
    return
  }
  if (type === 'turn_context') {
    s.model = clean(p.model || p.collaboration_mode?.settings?.model || s.model)
    s.effort = clean(p.effort || p.collaboration_mode?.settings?.reasoning_effort)
    s.cwd = clean(p.cwd || s.cwd)
    return
  }
  if (type === 'compacted' || p.type === 'context_compacted') s.compacted = true
  const recorded = type === 'token_usage_record' && p.usage && count(p.thread_token_usage?.total_tokens) > 0
  if (!recorded && (type !== 'event_msg' || p.type !== 'token_count')) return
  const limits = p.rate_limits
  if (limits && (!limits.limit_id || limits.limit_id === 'codex') && (limits.primary || limits.secondary)) {
    s.limits = { at, plan: clean(limits.plan_type), windows: [limits.primary, limits.secondary].filter(Boolean) }
  }
  s.win = count(p.info?.model_context_window) || s.win
  const total = recorded ? p.thread_token_usage : p.info?.total_token_usage
  const last = recorded ? p.usage : p.info?.last_token_usage
  if (recorded) s.recordedTotal = total.total_tokens
  else if (s.recordedTotal && total?.total_tokens <= s.recordedTotal) return
  const prev = s.total
  if (total) {
    s.total = total
    if (prev && (total.total_tokens != null ? total.total_tokens === prev.total_tokens :
      usageKeys.every(key => total[key] === prev[key]))) return
  }
  if (!total && !last) return
  if (s.fork && at <= s.started) return
  if (s.fork && !prev && !last) return
  const reset = !prev || total?.total_tokens < prev.total_tokens
  const [input, reads, output, reasoning, writes] = usageKeys.map(key =>
    last ? count(last[key]) : count(total[key] - (reset ? 0 : count(prev[key]))))
  if (!input && !output) return
  const cached = Math.min(input, reads)
  const written = Math.min(input - cached, writes)
  const model = (recorded && clean(p.model)) || s.model || s.selectedModel || 'unknown'
  const ctx = count(last?.total_tokens) || input + output
  const before = s.turns.at(-1)
  s.turns.push({
    sid: s.sid, turn: s.turns.length + 1, at, model, folder: basename(s.cwd), ctx,
    input, cached, written, out: output, reasoning, delta: input - cached,
    cache: input ? Math.round(100 * cached / input) : 0,
    compacted: !!s.compacted, prev: before?.ctx || 0, gap: before ? at - before.at : 0,
    ...price(model, input, cached, output, written),
  })
  s.compacted = false
}

function readRollout(file, old, stat) {
  const s = old && old.ino === stat.ino && old.size < stat.size ? old : { ino: stat.ino, offset: 0 }
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.allocUnsafe(256 * 1024)
    let offset = s.offset
    let pending = Buffer.alloc(0)
    while (offset < stat.size) {
      const n = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - offset), offset)
      if (!n) break
      offset += n
      const chunk = Buffer.concat([pending, buffer.subarray(0, n)])
      let start = 0
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        const line = chunk.toString('utf8', start, end)
        start = end + 1
        if (!/session_meta|turn_context|thread_settings_applied|token_usage_record|token_count|compacted/.test(line)) continue
        let record
        try { record = JSON.parse(line) } catch { s.errors = (s.errors || 0) + 1; continue }
        ingest(s, record)
      }
      pending = chunk.subarray(start)
      s.offset = offset - pending.length
    }
    s.size = stat.size
    s.mtime = stat.mtimeMs
    return s
  } finally {
    closeSync(fd)
  }
}

export function scan(home, cache = new Map()) {
  const seen = new Set()
  let errors = 0
  for (const dir of ['sessions', 'archived_sessions']) {
    const root = join(home, dir)
    let entries
    try { entries = readdirSync(root, { recursive: true, withFileTypes: true }) }
    catch (err) { if (err.code !== 'ENOENT') errors++; continue }
    for (const entry of entries) {
      if (!entry.isFile() || !/^rollout-.*\.jsonl$/.test(entry.name)) continue
      const file = join(entry.parentPath, entry.name)
      seen.add(file)
      try {
        const stat = statSync(file)
        let s = cache.get(file)
        if (!s || s.ino !== stat.ino || s.size !== stat.size || s.mtime !== stat.mtimeMs) {
          s = readRollout(file, s, stat)
          s.archived = dir === 'archived_sessions'
          cache.set(file, s)
        }
        errors += s.errors || 0
      } catch { errors++ }
    }
  }
  for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file)
  const sessions = new Map()
  for (const s of cache.values()) if (s.sid && !sessions.has(s.sid)) sessions.set(s.sid, s)
  return { sessions: [...sessions.values()], errors }
}

function table(turns, width) {
  const size = Math.max(7, Math.min(20, width - 29))
  const rows = ['\x1b[36mTurn ' + 'Model'.padEnd(size) + '    Cost  Input Cache\x1b[0m']
  for (const t of turns.slice(-12).reverse()) {
    const label = t.model.replace(/^gpt-/, '')
    const color = t.cache >= 90 ? 32 : t.cache >= 50 ? 33 : 35
    const cost = t.cost == null ? '--' : money(t.cost, t.cost < 0.01 ? 3 : 2)
    rows.push(String(t.turn).padEnd(5) + label.slice(0, size).padEnd(size) +
      cost.padStart(8) + '\x1b[32m' + k(t.input).padStart(7) + '\x1b[' + color + 'm' + (t.cache + '%').padStart(6) + '\x1b[0m')
    if (t.compacted) rows.push('\x1b[34m  ◆ Context compacted\x1b[0m')
  }
  return turns.length ? rows.join('\n') : ''
}

function midnight(now, daysAgo = 0) {
  const d = new Date(now * 1000)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime() / 1000
}

function dateKey(at) {
  const d = new Date(at * 1000)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

function limitsOf(snapshot, now) {
  const result = []
  for (const w of snapshot?.windows || []) {
    const m = count(w.window_minutes)
    if (!m || !Number.isFinite(w.used_percent) || !(count(w.resets_at) > now)) continue
    const key = m % 1440 === 0 ? m / 1440 + 'd' : m % 60 === 0 ? m / 60 + 'h' : m + 'm'
    result.push({ key, reset: w.resets_at, util: Math.min(1, Math.max(0, w.used_percent / 100)), seconds: m * 60 })
  }
  return result.sort((a, b) => a.seconds - b.seconds)
}

const sum = (turns, key) => turns.reduce((n, t) => n + (t[key] || 0), 0)
const byCost = (a, b) => b.cost - a.cost
const tier = (value, avg) => avg > 0 && value > 2 * avg ? 'red' : avg > 0 && value > 1.5 * avg ? 'yellow' : 'green'

function group(turns, field) {
  const groups = new Map()
  for (const t of turns) {
    if (t.cost == null) continue
    const name = t[field] || '?'
    const item = groups.get(name) || { name, cost: 0, at: 0 }
    item.cost += t.cost
    item.at = Math.max(t.at, item.at)
    groups.set(name, item)
  }
  return [...groups.values()].sort(byCost)
}

export function report(sessions, s, now, width = 58) {
  const start = midnight(now)
  const monthStart = midnight(now, new Date(now * 1000).getDate() - 1)
  const weekStart = midnight(now, (new Date(now * 1000).getDay() + 6) % 7)
  const daily = Array.from({ length: 30 }, (_, i) => {
    const at = midnight(now, 29 - i)
    return { d: dateKey(at), at, cost: 0, models: Object.create(null) }
  })
  const days = new Map(daily.map(d => [d.d, d]))
  const since = midnight(now, 59)
  const all = sessions.flatMap(x => x.turns).filter(t => t.at >= since && t.at <= now)
  const recent = all.filter(t => t.at >= daily[0].at)
  const today = recent.filter(t => t.at >= start)
  const priced = today.filter(t => t.cost != null)
  const hourly_avg = Array(24).fill(0)
  const unpriced = new Set()
  for (const t of recent) {
    if (t.cost == null) { unpriced.add(t.model); continue }
    const day = days.get(dateKey(t.at))
    day.cost += t.cost
    day.models[t.model] = (day.models[t.model] || 0) + t.cost
    if (t.at < start) hourly_avg[new Date(t.at * 1000).getHours()] += t.cost / 29
  }
  const spend = sum(recent, 'cost')
  const avg = spend / 30
  const hour = new Date(now * 1000).getHours()
  const fraction = new Date(now * 1000).getMinutes() / 60
  const typical = hourly_avg.slice(0, hour).reduce((a, b) => a + b, 0) + hourly_avg[hour] * fraction
  const dayCost = sum(priced, 'cost')
  const previous = sum(all.filter(t => t.at < daily[0].at), 'cost')
  const related = sessions.filter(x => x.provider === s.provider && x.account === s.account)
  const snapshot = related.filter(x => x.limits)
    .sort((a, b) => b.limits.at - a.limits.at)[0]?.limits
  const limits = limitsOf(snapshot, now)
  const accounts = new Set(related.map(x => x.sid))
  const by = {}
  let block = {}
  for (const l of limits) {
    const from = l.reset - l.seconds
    const active = recent.filter(t => t.at >= from && accounts.has(t.sid))
    const total = sum(active, 'cost')
    const rows = group(active, 'folder').map(x => ({ name: x.name, usd: x.cost }))
    by[l.key] = { total, rows }
    if (l.key === '5h') {
      const cph = total * 3600 / Math.max(60, now - from)
      block = { active: true, rem: (l.reset - now) / 60, cost: total, cph, tier: tier(cph, avg / 24) }
    }
  }
  const turns = s.turns
  const last = turns.at(-1)
  const cost = turns.some(t => t.cost == null) ? null : sum(turns, 'cost')
  for (const t of turns) if (t.cost == null) unpriced.add(t.model)
  const peers = group(recent.filter(t => t.at >= midnight(now, 6)), 'sid')
  const avg_session = peers.length ? sum(peers, 'cost') / peers.length : 0
  return {
    sid: s.sid, at: Math.floor(now), limits, extra: { by },
    codex: {
      provider: s.provider, version: s.version, plan: snapshot?.plan || '',
      unpriced: [...unpriced].join(', '), saved: sum(recent, 'saved'), savedToday: sum(today, 'saved'),
      cached: sum(recent, 'cached'), input: sum(recent, 'input'),
      sessionInput: sum(turns, 'input'), sessionCached: sum(turns, 'cached'),
      output: sum(turns, 'out'), reasoning: sum(turns, 'reasoning'),
      compactions: turns.filter(t => t.compacted).length + Number(!!s.compacted),
    },
    session: {
      folder: basename(s.cwd), model: s.selectedModel || s.model || last?.model,
      model_effort: s.selectedEffort || s.effort, model_tier: 'cyan', lastModel: last?.model,
      ctx: last?.ctx, win: s.win, cost, avg_session, tier: tier(cost, avg_session),
      rate: cost == null ? null : cost * 3600 / Math.max(60, now - s.started), rate_tier: 'green',
    },
    turns: { turns: turns.slice(-100).map(t => [t.turn, t.ctx, t.delta, t.cache, t.cost, t.at, false, t.out]) },
    table: table(turns, width - 4),
    today: {
      cost: dayCost, turns: priced.length, calls: today.length, turns_usd: dayCost,
      tokens: sum(today, 'input') + sum(today, 'out'), tier: tier(dayCost, typical),
      pred: typical > 0 ? dayCost * (spend - dayCost) / 29 / typical : null,
      typical_so_far: typical, unpriced: today.find(t => t.cost == null)?.model,
    },
    daily, hourly_avg, block,
    days30: { spend, prev: previous, avg, tier: tier(spend, previous) },
    week: sum(recent.filter(t => t.at >= weekStart), 'cost'),
    month: sum(all.filter(t => t.at >= monthStart), 'cost'),
    top: group(priced, 'sid').slice(0, 8).map(t => ({ sid: t.name, cost: t.cost, last: new Date(t.at * 1000).toISOString() })),
    top_turns: priced.sort(byCost).slice(0, 5),
    projects: group(recent, 'folder').slice(0, 12),
  }
}
