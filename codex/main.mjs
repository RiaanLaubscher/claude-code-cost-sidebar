import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { emitKeypressEvents } from 'node:readline'
import { stdin, stdout, env } from 'node:process'
import { promisify } from 'node:util'
import { locksOf, PC_ARGS, PC_CONFIG, PC_URL, pcHost, pcStatus } from '../mods/usage-panel/hooks/register.js'
import { report, scan } from './usage.mjs'
import { render } from './terminal.mjs'

const home = resolve(env.CODEX_HOME || join(homedir(), '.codex'))
const [mode, ...args] = process.argv.slice(2)

function launch([pid, ...argv]) {
  const cd = argv.findIndex(a => a === '-C' || a === '--cd')
  const cwd = resolve((cd < 0 ? argv.find(a => a.startsWith('--cd='))?.slice(5) : argv[cd + 1]) || '.')
  const resume = argv.indexOf('resume')
  const sid = resume < 0 ? undefined : argv.slice(resume + 1).find(a => /^[0-9a-f-]{36}$/i.test(a))
  const target = { pid: Number(pid), since: Date.now(), cwd, home, sid, resume: resume >= 0, worktree: argv.includes('--worktree') }
  const command = [process.execPath, import.meta.filename, '--follow', Buffer.from(JSON.stringify(target)).toString('base64url')]
  if (env.TMUX) {
    execFileSync('tmux', ['split-window', '-dh', '-l', '58', ...command], { stdio: 'inherit' })
  } else if (env.ITERM_SESSION_ID) {
    const id = env.ITERM_SESSION_ID.split(':').at(-1)
    const quoted = command.map(arg => '"' + arg.replace(/["\\]/g, '\\$&') + '"').join(' ')
    execFileSync('osascript', ['-l', 'JavaScript', join(import.meta.dirname, 'iterm.js'), id, quoted], { stdio: 'inherit' })
  } else {
    console.error('Open a second pane and run codex-panel --watch in this folder.')
  }
}

const rlock = join(homedir(), '.local/bin/rlock')

function readLocks() {
  try {
    return locksOf(execFileSync(rlock, ['status', '-json'], {
      encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
    }))
  } catch { return null }
}

function readPcHost() {
  try { return pcHost(readFileSync(join(homedir(), PC_CONFIG), 'utf8')) } catch { return '' }
}

async function readPc(host, timeout) {
  const at = Date.now() / 1000
  return { at, ...await pcStatus(host, async () => {
    const r = await fetch(PC_URL, { signal: AbortSignal.timeout(timeout) })
    if (!r.ok) throw new Error('HTTP ' + r.status)
    return r.text()
  }, async () => (await promisify(execFile)(rlock, PC_ARGS, { timeout })).stdout) }
}

async function watch(target) {
  const cache = new Map()
  const interactive = mode !== '--once' && !!stdout.isTTY && !!stdin.isTTY
  let sid = target.sid
  let choices = []
  let offset = 0
  let lines = []
  let locks
  let pc = null
  let pcReading = false
  let snapshot

  function paint() {
    const width = Math.min(80, stdout.columns || 58)
    const height = Math.max(1, stdout.rows - 1)
    const s = snapshot.sessions.find(x => x.sid === sid)
    if (width < 38) lines = ['Widen to 38 columns.']
    else if (!s) lines = ['◆ Codex · API estimates', '', sid ? 'Session not found' : 'Waiting for a Codex CLI session…']
    else lines = render(report(snapshot.sessions, s, Date.now() / 1000, width), width, locks, interactive && !env.NO_COLOR, pc)
    if (snapshot.errors) lines.unshift('Skipped unreadable data: ' + snapshot.errors)
    if (!interactive) {
      console.log(lines.join('\n'))
      if (!s) process.exitCode = 1
      return
    }
    offset = Math.max(0, Math.min(offset, Math.max(0, lines.length - height)))
    const visible = lines.slice(offset, offset + height)
    while (visible.length < height) visible.push('')
    const hint = '↑↓ scroll  [ ] session  q quit  ' + (offset + 1) + '/' + lines.length
    stdout.write('\x1b[H' + visible.map(line => '\x1b[2K' + line).join('\r\n') +
      '\r\n\x1b[2K\x1b[2m' + hint.slice(0, width) + '\x1b[0m')
  }

  function refresh() {
    if (target.pid) {
      try { process.kill(target.pid, 0) } catch { process.exit(0) }
    }
    snapshot = scan(target.home, cache)
    choices = snapshot.sessions.filter(x => !x.archived && (x.terminal || x.sid === target.sid))
      .sort((a, b) => b.mtime - a.mtime)
    if (!sid) {
      const eligible = choices.filter(x => !target.since || (target.resume ? x.mtime : x.started * 1000) >= target.since)
      sid = (eligible.find(x => x.cwd === target.cwd) || (!target.pid || target.resume || target.worktree ? eligible[0] : null))?.sid
    }
    locks = readLocks()
    if (interactive) pollPc()
    paint()
  }

  async function pollPc() {
    const host = locks ? readPcHost() : ''
    if (!host) { pc = null; return }
    if (pc?.host !== host) pc = { host, at: 0, offline: false, locks: [] }
    if (pcReading || Date.now() / 1000 - pc.at < 15) return
    pcReading = true
    try {
      pc = await readPc(host, 8000)
      paint()
    } finally { pcReading = false }
  }

  if (interactive) {
    emitKeypressEvents(stdin)
    stdin.setRawMode(true)
    stdout.write('\x1b[?1049h\x1b[?25l\x1b[?7l')
    process.on('exit', () => {
      stdin.setRawMode(false)
      stdout.write('\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l')
    })
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, () => process.exit(0))
    stdin.on('keypress', (ch, key) => {
      if (ch === 'q' || (key.ctrl && key.name === 'c')) process.exit(0)
      if (key.name === 'up' || ch === 'k') offset--
      if (key.name === 'down' || ch === 'j') offset++
      if (key.name === 'pageup') offset -= stdout.rows - 2
      if (key.name === 'pagedown' || ch === ' ') offset += stdout.rows - 2
      if (key.name === 'home' || ch === 'g') offset = 0
      if (key.name === 'end' || ch === 'G') offset = lines.length
      if ((ch === '[' || ch === ']') && choices.length) {
        const index = choices.findIndex(s => s.sid === sid)
        sid = choices[(index + (ch === ']' ? 1 : -1) + choices.length) % choices.length].sid
        offset = 0
      }
      paint()
    })
    stdout.on('resize', paint)
    setInterval(refresh, 5000)
  } else {
    const host = readLocks() ? readPcHost() : ''
    if (host) pc = await readPc(host, 3000)
  }
  refresh()
}

if (mode === '--split') {
  try { launch(args) }
  catch { console.error('Could not open a split. Run codex-panel --watch in another pane.') }
} else if (mode === '--follow') {
  await watch(JSON.parse(Buffer.from(args[0], 'base64url')))
} else if (mode === '--watch' || mode === '--once') {
  await watch({ sid: args[0], cwd: process.cwd(), home })
} else {
  console.log('codex-panel [Codex arguments]     Launch Codex with a right split in iTerm2 or tmux\n' +
    'codex-panel --watch [session ID]  Open just the panel in this pane\n' +
    'codex-panel --once [session ID]   Print a snapshot\n' +
    'codex-panel -- --help             Show Codex help')
}
