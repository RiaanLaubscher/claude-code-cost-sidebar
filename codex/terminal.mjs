import { stripVTControlCharacters } from 'node:util'
import { panel } from '../mods/usage-panel/hooks/register.js'

const colors = { gray: 8, cyan: 6, red: 1, green: 2, yellow: 3, blue: 4, magenta: 5 }
const reset = '\x1b[0m'
const ansi = /\x1b\[[\d;]+m|./gu
const cells = ch => ch.startsWith('\x1b') || /\p{Mark}/u.test(ch) ? 0 :
  /[\u3000-\u9fff\uac00-\ud7af\uff01-\uff60\p{Emoji_Presentation}]/u.test(ch) ? 2 : 1
const length = str => [...stripVTControlCharacters(str)].reduce((n, ch) => n + cells(ch), 0)
const pad = (str, width) => str + ' '.repeat(Math.max(0, width - length(str)))

function text(node) {
  if (typeof node === 'string') return node.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
  const fg = colors[node.color] ?? /^ansi256\((\d+)\)$/.exec(node.color)?.[1]
  const bg = colors[node.backgroundColor]
  const style = [node.bold && 1, node.dimColor && 2, fg != null && '38;5;' + fg, bg != null && '48;5;' + bg].filter(Boolean)
  const str = node.children.map(text).join('')
  return style.length ? '\x1b[' + style.join(';') + 'm' + str + reset : str
}

function fit(str, width, wrap = false) {
  if (length(str) <= width) return [str]
  const lines = []
  let row = '', used = 0, style = ''
  for (const [ch] of str.matchAll(ansi)) {
    if (ch.startsWith('\x1b')) style = ch === reset ? '' : ch
    const n = cells(ch)
    if (used + n > width) {
      lines.push(row + reset)
      if (!wrap) return lines
      row = style
      used = 0
    }
    row += ch
    used += n
  }
  return [...lines, row + reset]
}

function draw(node, width) {
  if (node.text) return fit(text(node), width, node.wrap === 'wrap')
  const rows = node.marginTop ? [''] : []
  if (node.borderStyle) {
    const edge = s => '\x1b[2;90m' + s + reset
    const rule = '─'.repeat(width - 2)
    const body = node.children.flatMap(child => draw(child, width - 4))
    return [edge('╭' + rule + '╮'), ...body.map(line => edge('│') + ' ' + pad(line, width - 4) + ' ' + edge('│')), edge('╰' + rule + '╯')]
  }
  if (node.flexDirection === 'column') return node.children.flatMap(child => draw(child, width))
  let gap = node.columnGap || 0
  let used = 0
  const columns = node.children.map(child => {
    const lines = draw(child, Math.max(1, width - used))
    const size = Math.max(0, ...lines.map(length))
    used += size + gap
    return { lines, size }
  })
  if (node.justifyContent === 'space-between') gap = Math.max(0, width - used)
  for (let i = 0; i < Math.max(...columns.map(c => c.lines.length)); i++) {
    const row = columns.map(c => pad(c.lines[i] || '', c.size)).join(' '.repeat(gap))
    rows.push(fit(row, width)[0])
  }
  return rows
}

export function render(d, width, locks, color = true, pc = null) {
  const Text = props => ({ ...props, text: true })
  const Box = props => props
  const extra = [Text({ children: ['Codex CLI ' + d.codex.version + ' · ' + (d.codex.provider || 'unknown provider')], wrap: 'wrap' })]
  const tree = panel(Box, Text, d, width, d.at, '', null, extra, null, d.limits, d.extra, null, locks, pc)
  const lines = tree.flatMap(node => draw(node, width))
  return color ? lines : lines.map(stripVTControlCharacters)
}
