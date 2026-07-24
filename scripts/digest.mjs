#!/usr/bin/env node
// Daily "second brain" digest → Telegram: what work changed across the fleet
// (new/changed/removed repos, commits, agents, memories, services, domains…).
// Complements server-watch (which handles infra health). Reads changes.json
// written by harvest.mjs. Sends via the busaba Telegram bot.
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSelf } from './fleet.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOME = homedir()
const DATA = join(HERE, '..', 'src', 'data')

// telegram creds from ~/.secrets/.env.telegram
const env = {}
try {
  for (const l of readFileSync(join(HOME, '.secrets', '.env.telegram'), 'utf8').split('\n')) {
    const m = l.match(/^\s*([A-Z_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
} catch { /* noop */ }
const TOKEN = env.TELEGRAM_BOT_TOKEN, CHAT = env.TELEGRAM_CHAT_ID
if (!TOKEN || !CHAT) { console.error('no telegram creds in ~/.secrets/.env.telegram'); process.exit(1) }

const graph = JSON.parse(readFileSync(join(DATA, 'graph.json'), 'utf8'))
let ch = null
try { ch = JSON.parse(readFileSync(join(DATA, 'changes.json'), 'utf8')) } catch { /* no baseline */ }

const GL = {
  agent: 'agents', repo: 'repos', commit: 'commits', 'memory-project': 'memories',
  'memory-reference': 'memories', 'memory-feedback': 'memories', 'memory-user': 'memories',
  note: 'notes', service: 'services', cron: 'cron/timers', domain: 'domains',
  workspace: 'workspaces', model: 'models', mcp: 'MCP', data: 'data',
  issue: 'issues/PRs', fleet: 'hosts', session: 'sessions',
}
const fmt = (bg) => Object.entries(bg || {}).sort((a, b) => b[1] - a[1]).map(([g, n]) => `${n} ${GL[g] || g}`).join(', ')

const s = graph.stats
const date = new Date().toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric' })
let msg = `🧠 <b>สมองที่สอง — สรุปประจำวัน</b> (${date})\n`
msg += `📊 ${s.nodes} neurons · ${s.links} links · ${s.sources.hosts} hosts\n`

if (!ch || !ch.hasBaseline) {
  msg += `\n(baseline แรก — ยังไม่มีข้อมูลเปรียบเทียบ)`
} else {
  const { added: a, changed: c, removed: r } = ch
  if (!a.count && !c.count && !r.count) {
    msg += `\n✅ ไม่มีการเปลี่ยนแปลงตั้งแต่ครั้งก่อน`
  } else {
    if (a.count) msg += `\n🆕 <b>เพิ่ม ${a.count}</b> — ${fmt(a.byGroup)}`
    if (c.count) msg += `\n🔄 <b>เปลี่ยน ${c.count}</b> — ${fmt(c.byGroup)}`
    if (r.count) msg += `\n❌ <b>หาย ${r.count}</b> — ${fmt(r.byGroup)}`
    const notable = (a.items || []).filter(i => ['repo', 'agent', 'domain', 'service', 'workspace', 'mcp'].includes(i.group)).slice(0, 8)
    if (notable.length) msg += `\n\n<b>ของใหม่:</b>\n` + notable.map(i => `• ${i.label} <i>(${GL[i.group] || i.group}${i.host ? '·' + i.host : ''})</i>`).join('\n')
    const down = (r.items || []).filter(i => i.group === 'service').slice(0, 6)
    if (down.length) msg += `\n\n⚠️ <b>service หาย (อาจล่ม):</b>\n` + down.map(i => `• ${i.label} <i>${i.host || ''}</i>`).join('\n')
  }
}
const link = getSelf().baseUrl
if (link) msg += `\n\n🔗 ${link}`

// send via curl — node fetch can't reach api.telegram.org from this host (IPv6/IP
// timeout) but curl does (same path news-brief.sh uses daily).
try {
  const out = execFileSync('curl', [
    '-s', '--max-time', '15', '-X', 'POST',
    `https://api.telegram.org/bot${TOKEN}/sendMessage`,
    '--data-urlencode', `chat_id=${CHAT}`,
    '--data-urlencode', `text=${msg}`,
    '-d', 'parse_mode=HTML',
    '-d', 'disable_web_page_preview=true',
  ], { encoding: 'utf8', timeout: 20000 })
  const j = JSON.parse(out || '{}')
  console.log('telegram sendMessage:', j.ok ? 'ok ✅' : out.slice(0, 160))
  process.exit(j.ok ? 0 : 1)
} catch (e) {
  console.error('telegram send failed:', String((e && e.message) || e).slice(0, 160)); process.exit(1)
}
