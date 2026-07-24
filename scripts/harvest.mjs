#!/usr/bin/env node
/**
 * harvest.mjs — scan the whole bmt "second brain" and emit a neural graph.
 *
 * Sources (auto-harvested, all optional/defensive):
 *   1. Memory files   ~/.claude/projects/-home-bmt/memory/*.md  (+ [[wikilinks]])
 *   2. Memory index   ~/.claude/projects/-home-bmt/memory/MEMORY.md  (titles + emoji)
 *   3. Workspaces     ~/workspaces (each dir)
 *   4. Agents         ~/bwoc/agents (agent-* dirs)
 *   5. Sessions       ~/ai-stack/SESSION-HANDOFF-*.md
 *   6. Fleet nodes    `tailscale status --json`  (online hosts)
 *
 * Output: src/data/graph.json  { generatedAt, stats, nodes, links }
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getFleet, getSshKey } from './fleet.mjs'

const HOME = homedir()
const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = join(HERE, '..', 'src', 'data', 'graph.json')

const MEM_DIR = join(HOME, '.claude', 'projects', '-home-bmt', 'memory')
const WORKSPACES = join(HOME, 'workspaces')
const AGENTS_DIR = join(HOME, 'bwoc', 'agents')
const HANDOFF_DIR = join(HOME, 'ai-stack')

const nodes = new Map() // id -> node
const links = []        // {source, target, kind}

const addNode = (id, props) => {
  if (!id) return null
  if (!nodes.has(id)) nodes.set(id, { id, ...props })
  else Object.assign(nodes.get(id), props) // last-write enriches
  return nodes.get(id)
}
const linkKey = new Set()
const addLink = (source, target, kind = 'rel') => {
  if (!source || !target || source === target) return
  const k = source < target ? `${source}|${target}` : `${target}|${source}`
  if (linkKey.has(k)) return
  linkKey.add(k)
  links.push({ source, target, kind })
}
const safe = (fn, fallback) => { try { return fn() } catch { return fallback } }

// ---- 0. brain core -------------------------------------------------------
const CORE = 'core:bmt'
addNode(CORE, { label: 'ที่รัก · bmt', group: 'core', kind: 'brain',
  description: 'BeMind Technology — สมองที่สองรวมทุกงานทุก fleet' })

// ---- 1+2. memories -------------------------------------------------------
// Parse MEMORY.md index for pretty titles/emoji + hooks, keyed by target file.
const indexTitles = {}
safe(() => {
  const idx = readFileSync(join(MEM_DIR, 'MEMORY.md'), 'utf8')
  const re = /^- \[([^\]]+)\]\(([^)]+)\)\s*(?:—|-)?\s*(.*)$/gm
  let m
  while ((m = re.exec(idx))) {
    const [, title, target, hook] = m
    const file = basename(target)
    indexTitles[file] = { title: title.trim(), hook: hook.trim() }
  }
})

const parseFrontmatter = (raw) => {
  const fm = { name: null, description: null, type: null }
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---/)
  if (!fmMatch) return { fm, body: raw }
  const head = fmMatch[1]
  const body = raw.slice(fmMatch[0].length)
  const nameM = head.match(/^name:\s*(.+)$/m); if (nameM) fm.name = nameM[1].trim()
  const descM = head.match(/^description:\s*(.+)$/m); if (descM) fm.description = descM[1].trim()
  const typeM = head.match(/^\s*type:\s*(.+)$/m); if (typeM) fm.type = typeM[1].split('|')[0].trim().split(/\s/)[0]
  return { fm, body }
}

const memoryFiles = safe(() =>
  readdirSync(MEM_DIR).filter(f => f.endsWith('.md') && f !== 'MEMORY.md'), [])

const memById = {} // slug -> node id
for (const file of memoryFiles) {
  const raw = safe(() => readFileSync(join(MEM_DIR, file), 'utf8'), '')
  if (!raw) continue
  const { fm, body } = parseFrontmatter(raw)
  const slug = fm.name || file.replace(/\.md$/, '')
  const id = `mem:${slug}`
  const meta = indexTitles[file] || {}
  const type = fm.type && ['user', 'feedback', 'project', 'reference'].includes(fm.type) ? fm.type : 'project'
  addNode(id, {
    label: meta.title || slug,
    group: `memory-${type}`,
    kind: 'memory',
    memType: type,
    description: fm.description || meta.hook || '',
    text: body.slice(0, 600),
  })
  memById[slug] = id
  memById[file.replace(/\.md$/, '')] = id
  // wikilinks -> other memories
  const links2 = [...body.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)].map(x => x[1].trim())
  addNode(id).__links = links2
  addNode(id).__scan = (meta.title || '') + ' ' + (fm.description || '') + ' ' + body
}
// resolve wikilinks after all memories exist
for (const file of memoryFiles) {
  const slug = (parseFrontmatter(safe(() => readFileSync(join(MEM_DIR, file), 'utf8'), '')).fm.name) || file.replace(/\.md$/, '')
  const id = memById[slug]
  const node = id && nodes.get(id)
  if (!node || !node.__links) continue
  for (const l of node.__links) {
    const target = memById[l] || memById[l.replace(/\.md$/, '')]
    if (target) addLink(id, target, 'wikilink')
  }
}

// ---- 3. workspaces -------------------------------------------------------
const workspaceIds = []
safe(() => {
  for (const name of readdirSync(WORKSPACES)) {
    const p = join(WORKSPACES, name)
    if (!safe(() => statSync(p).isDirectory(), false)) continue
    const id = `ws:${name}`
    addNode(id, { label: name, group: 'workspace', kind: 'workspace',
      description: `workspace — ${name}` })
    workspaceIds.push({ id, name })
    addLink(CORE, id, 'structural')
  }
})

// ---- 4. agents -----------------------------------------------------------
const agentIds = []
safe(() => {
  for (const dir of readdirSync(AGENTS_DIR)) {
    if (!dir.startsWith('agent-')) continue
    const short = dir.replace(/^agent-/, '')
    const id = `agent:${short}`
    addNode(id, { label: dir, group: 'agent', kind: 'agent', short,
      description: `AI agent — ${dir}` })
    agentIds.push({ id, short })
  }
})
// busaba is the orchestrator hub: core -> busaba -> other agents
const busaba = agentIds.find(a => a.short === 'busaba')
if (busaba) {
  addLink(CORE, busaba.id, 'structural')
  for (const a of agentIds) if (a.id !== busaba.id) addLink(busaba.id, a.id, 'orchestrates')
} else {
  for (const a of agentIds) addLink(CORE, a.id, 'structural')
}

// ---- 5. sessions ---------------------------------------------------------
safe(() => {
  for (const f of readdirSync(HANDOFF_DIR)) {
    if (!/^SESSION-HANDOFF-.*\.md$/.test(f)) continue
    const date = f.replace(/^SESSION-HANDOFF-/, '').replace(/\.md$/, '')
    const id = `session:${date}`
    const raw = safe(() => readFileSync(join(HANDOFF_DIR, f), 'utf8'), '')
    const firstLine = raw.split('\n').find(l => l.trim() && !l.startsWith('#')) || ''
    addNode(id, { label: `session ${date}`, group: 'session', kind: 'session',
      description: firstLine.slice(0, 160) || `session handoff ${date}` })
    addLink(CORE, id, 'structural')
  }
})

// ---- 6. fleet (live tailscale) ------------------------------------------
const fleetHosts = []
safe(() => {
  const raw = execSync('tailscale status --json', { encoding: 'utf8', timeout: 8000 })
  const ts = JSON.parse(raw)
  const consider = (n, self) => {
    if (!n) return
    const os = (n.OS || '').toLowerCase()
    const online = self || n.Online
    if (!online) return
    const host = n.HostName || '?'
    const ip = (n.TailscaleIPs || [])[0] || ''
    const isServer = os === 'linux'
    const id = `fleet:${host}`
    addNode(id, {
      label: host, group: 'fleet', kind: 'fleet',
      fleetOS: os, ip, server: isServer, self: !!self,
      description: `${self ? 'hub · ' : ''}${os} · ${ip}`,
    })
    fleetHosts.push({ id, host, os })
    addLink(CORE, id, 'fleet')
  }
  consider(ts.Self, true)
  for (const k in (ts.Peer || {})) consider(ts.Peer[k], false)
}, null)

// ---- 6.5 repos + commits (git) ------------------------------------------
// Add each real git repo under ~/workspaces as a node under its workspace,
// then thread its most-recent commits into a history strand (repo->c0->c1...).
const INCLUDE_AUDIT = process.env.INCLUDE_AUDIT === '1'
// backlog indexing: deeper commit history (was 8) for a more complete brain;
// still capped per-repo so a 30k-commit mega-repo can't explode the graph.
const COMMITS_PER_REPO = Math.max(0, Number(process.env.COMMITS_PER_REPO || 30))
const wsNameSet = new Set(workspaceIds.map(w => w.name))
let repoCount = 0, commitCount = 0, tagCount = 0

const gitRepoDirs = safe(() => {
  const out = execSync(
    `find "${WORKSPACES}" -maxdepth 4 -type d -name .git -not -path "*/node_modules/*"`,
    { encoding: 'utf8', timeout: 25000, maxBuffer: 16 * 1024 * 1024 })
  return out.split('\n').filter(Boolean).map(p => dirname(p))
}, [])

const US = '\x1f' // unit separator between commit fields
const freshRe = /(second|minute|hour|day|week)s? ago/

for (const repoPath of gitRepoDirs) {
  const rel = repoPath.replace(WORKSPACES + '/', '')
  const isAudit = rel.startsWith('repo-audit/repos/')
  if (!INCLUDE_AUDIT && isAudit) continue
  const wsName = rel.split('/')[0]
  const wsId = `ws:${wsName}`
  if (!wsNameSet.has(wsName)) { addNode(wsId, { label: wsName, group: 'workspace', kind: 'workspace' }); addLink(CORE, wsId, 'structural'); wsNameSet.add(wsName) }

  const total = safe(() => execSync(`git -C "${repoPath}" rev-list --count HEAD`, { encoding: 'utf8', timeout: 8000 }).trim(), '0')
  const nTotal = parseInt(total, 10) || 0
  if (nTotal === 0) continue

  const repoId = `repo:${rel}`
  const short = rel.replace(/\/\.git$/, '').split('/').slice(-1)[0]
  addNode(repoId, {
    label: short, group: 'repo', kind: 'repo',
    path: rel, workspace: wsName, commits: nTotal,
    description: `repo · ${nTotal} commits · workspace ${wsName}`,
  })
  addLink(wsId, repoId, 'contains')
  repoCount++

  if (COMMITS_PER_REPO === 0 || isAudit) continue // audit clones = nodes only, no commit explosion
  const raw = safe(() => execSync(
    `git -C "${repoPath}" log -n ${COMMITS_PER_REPO} --no-merges --pretty=format:%H${US}%h${US}%s${US}%an${US}%ar`,
    { encoding: 'utf8', timeout: 8000 }), '')
  let prev = repoId
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const [sha, hsha, subject, author, ago] = line.split(US)
    if (!sha) continue
    const cid = `commit:${sha.slice(0, 10)}@${rel}`
    const subj = (subject || '').trim()
    addNode(cid, {
      label: `${hsha} ${subj}`.slice(0, 34), group: 'commit', kind: 'commit',
      sha: hsha, subject: subj, author, ago, repo: short, workspace: wsName,
      fresh: freshRe.test(ago || ''),
      description: `✍️ ${author || '?'} · ${ago || ''}`,
      text: subj,
    })
    addLink(prev, cid, 'history')
    prev = cid
    commitCount++
  }

  // git tags (releases) — historical milestones, newest first, capped
  if (!isAudit) {
    const tags = safe(() => execSync(`git -C "${repoPath}" tag --sort=-creatordate`, { encoding: 'utf8', timeout: 5000 }), '')
      .split('\n').map(s => s.trim()).filter(Boolean).slice(0, 12)
    for (const tg of tags) {
      const tid = `tag:${rel}:${tg}`
      if (nodes.has(tid)) continue
      addNode(tid, { label: tg, group: 'commit', kind: 'commit', isTag: true, repo: short, workspace: wsName, description: `🏷 release ${tg} · ${short}` })
      addLink(repoId, tid, 'contains'); tagCount++
    }
    // git branches (work lines) — remote branches, newest first, skip default/HEAD, capped
    const branches = safe(() => execSync(`git -C "${repoPath}" for-each-ref --sort=-committerdate --format='%(refname:short)' refs/remotes/origin`, { encoding: 'utf8', timeout: 5000 }), '')
      .split('\n').map(s => s.trim().replace(/^origin\//, '')).filter(b => b && b !== 'HEAD' && !/^(main|master|HEAD)$/.test(b)).slice(0, 8)
    for (const br of branches) {
      const bid = `branch:${rel}:${br}`
      if (nodes.has(bid)) continue
      addNode(bid, { label: br, group: 'commit', kind: 'commit', isBranch: true, repo: short, workspace: wsName, description: `🌿 branch ${br} · ${short}` })
      addLink(repoId, bid, 'contains'); tagCount++
    }
  }
}

// ---- 6.6 live services + docker + cron (per host) -----------------------
// The "living tissue" + "autonomic reflexes": what is actually running now,
// on every server in the fleet. Local runs directly; remote hosts go over
// ssh and are OPT-IN via HARVEST_REMOTE=1 (owner-approved fleet access).
// Fleet + ssh creds resolve live from tailscale + fleet.config.json (gitignored).
// Nothing is hardcoded here; see scripts/fleet.mjs.
const SSH_KEY = getSshKey()
const HOSTS = getFleet({ remote: process.env.HARVEST_REMOTE === '1' })
// resolve the fleet node for a host by tailscale IP (names may differ from HostName)
const ipToFleet = new Map()
for (const n of nodes.values()) if (n.kind === 'fleet' && n.ip) ipToFleet.set(n.ip, n.id)

// mac launchd: keep only the owner's own services (allowlist); the rest is macOS noise
const MAC_KEEP = /^(actions\.runner|ai\.hermes|colony\.|bwoc|tech\.bemind|com\.bemindlabs|com\.ollama|homebrew\.mxcl|dev\.bemind|hermes)/i
const cleanMac = (l) => {
  if (l.startsWith('colony.heartbeat.')) return l.slice(17)
  const s = l.replace(/\.\d[\d.]*$/, '').replace(/^application\./, '')
    .replace(/^homebrew\.mxcl\./, '').replace(/^actions\.runner\.[^.]+\./, '')
  const p = s.split('.')
  return p.length > 1 ? p[p.length - 1] : s
}
const runOn = (host, cmd) => safe(() => {
  if (!host.ssh) return execSync(cmd, { encoding: 'utf8', timeout: 12000, maxBuffer: 8 * 1024 * 1024 })
  const q = cmd.replace(/'/g, `'\\''`)
  return execSync(
    `ssh -i "${SSH_KEY}" -o StrictHostKeyChecking=no -o ConnectTimeout=8 -o BatchMode=yes ${host.ssh} '${q}'`,
    { encoding: 'utf8', timeout: 22000, maxBuffer: 8 * 1024 * 1024 })
}, '')

const SYS_NOISE = /^(systemd|user@|user-runtime|getty|serial-getty|dbus|polkit|networkd|resolved|timesyncd|journald|logind|udevd|udisks|upower|rsyslog|cron|sshd?|snapd|containerd|docker|walinuxagent|multipathd|packagekit|accounts-daemon|thermald|chronyd?|ntp|unattended|ModemManager|bluetooth|cupsd?|avahi|smartd|irqbalance|wpa_supplicant|NetworkManager|rpcbind|gdm|lightdm|colord|switcheroo|power-profiles|fwupd|dm-event|lvm2|plymouth|apparmor|kmod|e2scrub|logrotate|man-db|fstrim|motd|dpkg|apt|blk-availability|emergency|rescue|console-|finalrd|keyboard|setvtrgb|uuidd|polkitd)/i

const wsLookup = new Map(workspaceIds.map(w => [w.name.toLowerCase(), `ws:${w.name}`]))
const agentLookup = new Map(agentIds.map(a => [a.short, a.id]))
const repoLookup = new Map()
for (const n of nodes.values()) if (n.kind === 'repo') repoLookup.set(n.label.toLowerCase(), n.id)

const linkToCode = (id, rawName) => {
  const key = rawName.toLowerCase().replace(/-(app|web|db|service|coordinator|cli|recv|server|daemon)$/g, '').trim()
  if (repoLookup.has(key)) addLink(id, repoLookup.get(key), 'runs')
  else if (wsLookup.has(key)) addLink(id, wsLookup.get(key), 'runs')
  for (const [short, aid] of agentLookup) if (short.length >= 4 && key.includes(short)) addLink(id, aid, 'runs')
}

let serviceCount = 0, cronCount = 0, macAgentCount = 0
for (const host of HOSTS) {
  const fleetId = ipToFleet.get(host.ip) || `fleet:${host.name}`
  if (!nodes.has(fleetId)) { addNode(fleetId, { label: host.name, group: 'fleet', kind: 'fleet', server: host.type !== 'mac', ip: host.ip }); addLink(CORE, fleetId, 'fleet') }

  if (host.type === 'mac') {
    // launchd — allowlist the owner's own services; colony.heartbeat.* become agents
    const ll = runOn(host, `launchctl list`)
    for (const line of ll.split('\n')) {
      const label = (line.split(/\s+/)[2] || '').trim()
      if (!label || !MAC_KEEP.test(label)) continue
      const isAgent = /^colony\.heartbeat\./.test(label) || /(^|\.)bwoc|agent/i.test(label)
      const short = cleanMac(label)
      if (isAgent) {
        const id = `agent:mac:${host.name}:${short}`
        addNode(id, { label: short, group: 'agent', kind: 'agent', runtime: 'launchd', host: host.name,
          description: `agent (launchd) · ${host.name}` })
        addLink(fleetId, id, 'hosts')
        if (busaba) addLink(id, busaba.id, 'orchestrates')
        macAgentCount++
      } else {
        const id = `svc:${host.name}:${short}`
        addNode(id, { label: short, group: 'service', kind: 'service', runtime: 'launchd', host: host.name,
          description: `launchd service · ${host.name}` })
        addLink(fleetId, id, 'hosts'); linkToCode(id, short); serviceCount++
      }
    }
  } else {
    // systemd (running, minus OS noise)
    const sysd = runOn(host, `systemctl list-units --type=service --state=running --no-legend --plain`)
    for (const line of sysd.split('\n')) {
      const name = (line.trim().split(/\s+/)[0] || '').replace(/\.service$/, '')
      if (!name || SYS_NOISE.test(name)) continue
      const id = `svc:${host.name}:${name}`
      addNode(id, { label: name, group: 'service', kind: 'service', runtime: 'systemd', host: host.name,
        description: `systemd service · ${host.name}` })
      addLink(fleetId, id, 'hosts'); linkToCode(id, name); serviceCount++
    }
  }

  // docker containers (deployed apps)
  const dk = runOn(host, `docker ps --format '{{.Names}}|{{.Image}}|{{.Ports}}'`)
  for (const line of dk.split('\n')) {
    if (!line.trim()) continue
    const [name, image, ports] = line.split('|')
    if (!name) continue
    const id = `dock:${host.name}:${name}`
    const portList = (ports || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 4).join(', ')
    addNode(id, { label: name, group: 'service', kind: 'service', runtime: 'docker', host: host.name,
      image: (image || '').trim(), ports: portList,
      description: `docker · ${(image || '').trim()}${portList ? ' · ' + portList : ''} · ${host.name}` })
    addLink(fleetId, id, 'hosts'); linkToCode(id, name); serviceCount++
  }

  // cron (autonomic reflexes)
  const cron = runOn(host, `crontab -l`)
  let ci = 0
  for (const line of cron.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const fields = t.split(/\s+/)
    if (fields.length < 6) continue
    const schedule = fields.slice(0, 5).join(' ')
    const rest = fields.slice(5).join(' ')
    const comment = rest.includes('#') ? rest.split('#').slice(1).join('#').trim() : ''
    const cmdPart = rest.split('#')[0]
    const scriptGuess = (cmdPart.match(/[\w.-]+\.(sh|py|mjs|js)/) || [])[0] || cmdPart.split(/\s+/).slice(-1)[0]
    const label = (comment || basename(scriptGuess || 'cron')).slice(0, 30)
    const id = `cron:${host.name}:${ci++}`
    addNode(id, { label, group: 'cron', kind: 'cron', host: host.name, schedule,
      description: `⏱ ${schedule} · ${host.name}`, text: rest.slice(0, 200) })
    addLink(fleetId, id, 'hosts')
    // attach cron to the code/agent it drives
    linkToCode(id, basename(scriptGuess || '').replace(/\.(sh|py|mjs|js)$/, ''))
    cronCount++
  }
}

// ---- 6.7 memories (ALL levels) + notes + agents + models + timers -------

// (a) memories at every level — each ~/.claude/projects/*/memory dir
const CLAUDE_PROJECTS = join(HOME, '.claude', 'projects')
const wsByNorm = new Map(workspaceIds.map(w => [w.name.replace(/\./g, '-').toLowerCase(), `ws:${w.name}`]))
const resolveContext = (dirName) => {
  const d = dirName.toLowerCase()
  const am = d.match(/agents?-agent-([a-z0-9-]+)$/) || d.match(/-tg-([a-z0-9]+)$/)
  if (am && agentLookup.has(am[1])) return { id: agentLookup.get(am[1]), ctx: am[1] }
  let best = null
  for (const [norm, id] of wsByNorm) if (d.includes('-workspaces-' + norm) && (!best || norm.length > best.norm.length)) best = { norm, id }
  if (best) return { id: best.id, ctx: best.norm }
  return { id: CORE, ctx: 'root' }
}
let multiMemCount = 0
for (const pd of safe(() => readdirSync(CLAUDE_PROJECTS), [])) {
  if (pd === '-home-bmt') continue // root memory already harvested in §1/2
  const mdir = join(CLAUDE_PROJECTS, pd, 'memory')
  const files = safe(() => readdirSync(mdir).filter(f => f.endsWith('.md') && f !== 'MEMORY.md'), [])
  if (!files.length) continue
  const { id: ctxId, ctx } = resolveContext(pd)
  for (const f of files) {
    const raw = safe(() => readFileSync(join(mdir, f), 'utf8'), '')
    if (!raw) continue
    const { fm, body } = parseFrontmatter(raw)
    const slug = fm.name || f.replace(/\.md$/, '')
    const type = fm.type && ['user', 'feedback', 'project', 'reference'].includes(fm.type) ? fm.type : 'project'
    const id = `mem:${ctx}:${slug}`
    if (nodes.has(id)) continue
    addNode(id, { label: slug, group: `memory-${type}`, kind: 'memory', memType: type,
      context: ctx, description: fm.description || '', text: body.slice(0, 600) })
    addLink(ctxId, id, 'remembers'); multiMemCount++
  }
}

// (b) every agent across all workspaces (was: only 7 bwoc)
let wsAgentCount = 0
const agentDirs = safe(() => execSync(
  `find "${WORKSPACES}" -maxdepth 4 -type d -name 'agent-*' -not -path '*/node_modules/*' -not -path '*/repo-audit/repos/*'`,
  { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 }).split('\n').filter(Boolean), [])
for (const dir of agentDirs) {
  const rel = dir.replace(WORKSPACES + '/', '')
  const wsName = rel.split('/')[0]
  const short = basename(dir).replace(/^agent-/, '')
  const id = `agent:ws:${wsName}:${short}`
  if (nodes.has(id)) continue
  const wsId = `ws:${wsName}`
  if (!nodes.has(wsId)) { addNode(wsId, { label: wsName, group: 'workspace', kind: 'workspace' }); addLink(CORE, wsId, 'structural') }
  addNode(id, { label: short, group: 'agent', kind: 'agent', workspace: wsName, description: `agent · ${wsName}` })
  addLink(wsId, id, 'team'); wsAgentCount++
}

// (c) notes at every level (capped per workspace to avoid domination).
// Sort NEWEST-first (by mtime) so the cap keeps the most relevant recent notes,
// not an arbitrary filesystem-order slice; skip low-value folder README.md files.
let noteCount = 0
// backlog indexing: index ALL notes (was capped at 15) for a complete brain;
// mtime sort still orders them, readme skip still applies.
const NOTE_CAP = Number(process.env.NOTE_CAP || 9999)
const noteRaw = safe(() => execSync(
  `find "${WORKSPACES}" -maxdepth 6 -type f \\( -path '*/notes/*.md' -o -iname '*retro*.md' -o -iname '.kickoff.md' -o -iname '*handoff*.md' \\) -not -path '*/node_modules/*' -not -path '*/repo-audit/repos/*' -not -path '*/.git/*' -printf '%T@\\t%p\\n'`,
  { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024 }).split('\n').filter(Boolean), [])
const noteFiles = noteRaw
  .map(l => { const i = l.indexOf('\t'); return { mtime: parseFloat(l.slice(0, i)) || 0, f: l.slice(i + 1) } })
  .filter(x => !/\/readme\.md$/i.test(x.f))
  .sort((a, b) => b.mtime - a.mtime)
const perWs = {}
for (const { f } of noteFiles) {
  const rel = f.replace(WORKSPACES + '/', '')
  const wsName = rel.split('/')[0]
  if ((perWs[wsName] = (perWs[wsName] || 0)) >= NOTE_CAP) continue
  perWs[wsName]++
  const wsId = `ws:${wsName}`
  if (!nodes.has(wsId)) { addNode(wsId, { label: wsName, group: 'workspace', kind: 'workspace' }); addLink(CORE, wsId, 'structural') }
  const raw = safe(() => readFileSync(f, 'utf8'), '')
  const firstLine = (raw.split('\n').find(l => l.trim() && !l.startsWith('---')) || '').replace(/^#+\s*/, '').slice(0, 120)
  const id = `note:${rel}`
  addNode(id, { label: basename(f).replace(/\.md$/, ''), group: 'note', kind: 'note', workspace: wsName,
    description: firstLine || `note · ${wsName}`, text: raw.slice(0, 400) })
  const am = rel.match(/agent-([a-z0-9-]+)\//i)
  const aId = am ? `agent:ws:${wsName}:${am[1]}` : null
  addLink(aId && nodes.has(aId) ? aId : wsId, id, 'notes'); noteCount++
}

// (d) Ollama models per host (shared node linked to each host that serves it)
let modelCount = 0
for (const host of HOSTS) {
  const out = runOn(host, `ollama list`)
  for (const line of out.split('\n').slice(1)) {
    const name = (line.trim().split(/\s+/)[0] || '')
    if (!name || !line.trim()) continue
    const id = `model:${name}`
    if (!nodes.has(id)) { addNode(id, { label: name, group: 'model', kind: 'model', description: `local AI model` }); modelCount++ }
    addLink(ipToFleet.get(host.ip) || `fleet:${host.name}`, id, 'serves')
  }
}

// (e) systemd timers (scheduled reflexes) on linux hosts
let timerCount = 0
const TIMER_NOISE = /(apt|man-db|logrotate|fstrim|motd|dpkg|e2scrub|fwupd|snapd|systemd|phpsession|plocate|ua-|update-notifier|anacron|sysstat|apport)/i
for (const host of HOSTS) {
  if (host.type === 'mac') continue
  const out = runOn(host, `systemctl list-timers --all --no-legend`)
  for (const line of out.split('\n')) {
    const unit = (line.trim().split(/\s+/).pop() || '')
    if (!unit.endsWith('.service')) continue
    const name = unit.replace(/\.service$/, '')
    if (!name || TIMER_NOISE.test(name)) continue
    const id = `timer:${host.name}:${name}`
    if (nodes.has(id)) continue
    addNode(id, { label: name, group: 'cron', kind: 'cron', host: host.name, description: `⏱ timer · ${host.name}` })
    addLink(ipToFleet.get(host.ip) || `fleet:${host.name}`, id, 'hosts'); timerCount++
  }
}

// ---- 6.8 domains / served endpoints (external surfaces) -----------------
// Public vhosts (nginx-proxy) + tailnet-served endpoints (tailscale serve).
let domainCount = 0
const addDomain = (host, extra = {}) => {
  const h = host.trim().toLowerCase()
  if (!h || h === '_' || h.startsWith('*')) return
  const id = `domain:${h}`
  if (nodes.has(id)) return
  addNode(id, { label: h, group: 'domain', kind: 'domain', description: extra.desc || `web endpoint`, ...extra })
  addLink(CORE, id, 'exposes')
  // link to the app it fronts, by leading label (accounting.bemind.tech -> accounting)
  const app = h.split('.')[0]
  for (const [k, wid] of [...wsLookup]) if (k === app) addLink(id, wid, 'serves')
  for (const n of nodes.values()) if (n.kind === 'service' && n.label.toLowerCase().replace(/-(app|web|db)$/, '') === app) addLink(id, n.id, 'serves')
  domainCount++
}
// public domains from nginx-proxy server_name directives
const vhosts = safe(() => execSync(
  `docker exec nginx-proxy sh -c 'grep -rhoE "server_name [^;]+" /etc/nginx/conf.d/ 2>/dev/null'`,
  { encoding: 'utf8', timeout: 8000 }), '')
for (const line of vhosts.split('\n')) {
  for (const d of line.replace(/server_name\s+/, '').split(/\s+/)) {
    if (d.includes('.')) addDomain(d, { desc: 'public domain (nginx-proxy)', public: true })
  }
}
// tailnet-served endpoints
const serve = safe(() => execSync(`tailscale serve status`, { encoding: 'utf8', timeout: 6000 }), '')
for (const m of serve.matchAll(/https?:\/\/([^\s]+)/g)) {
  addDomain(m[1], { desc: 'tailnet-served endpoint' })
}

// ---- 6.9 extra sources + deeper cross-links -----------------------------

// (a) MCP servers — the tools the brain itself can use
let mcpCount = 0
const claudeCfg = safe(() => JSON.parse(readFileSync(join(HOME, '.claude.json'), 'utf8')), null)
for (const name of Object.keys((claudeCfg && claudeCfg.mcpServers) || {})) {
  const id = `mcp:${name}`
  addNode(id, { label: name, group: 'mcp', kind: 'mcp', description: `MCP server / tool` })
  addLink(CORE, id, 'uses')
  for (const n of nodes.values()) if (n.kind === 'service' && n.label.toLowerCase().includes(name.toLowerCase())) addLink(id, n.id, 'runs')
  mcpCount++
}

// (b) Qdrant collections (RAG data) — attach to the qdrant service
let dataCount = 0
const qJson = safe(() => JSON.parse(execSync(`curl -s --max-time 5 http://127.0.0.1:10300/collections`, { encoding: 'utf8', timeout: 7000 })), null)
if (qJson && qJson.result && qJson.result.collections) {
  const qsvc = [...nodes.values()].find(n => n.kind === 'service' && /qdrant/i.test(n.label))
  for (const c of qJson.result.collections) {
    const id = `data:qdrant:${c.name}`
    addNode(id, { label: c.name, group: 'data', kind: 'data', description: `qdrant collection (RAG vector store)` })
    addLink(qsvc ? qsvc.id : CORE, id, 'contains'); dataCount++
  }
}

// (b2) Postgres / MariaDB databases — attach each DB to its container service.
// OPT-IN via INDEX_DB=1: reads prod DB containers (accounting/trading etc), so it
// stays off unless the owner explicitly enables it.
if (process.env.INDEX_DB === '1') for (const sv of [...nodes.values()].filter(n => n.kind === 'service' && n.runtime === 'docker' && n.host === 'bemindlabs' && /postgres|mariadb|mysql/i.test(n.image || ''))) {
  const c = sv.label, isPg = /postgres/i.test(sv.image || '')
  let dbs = ''
  if (isPg) {
    const envLine = safe(() => execSync(`docker inspect ${c} --format '{{range .Config.Env}}{{println .}}{{end}}'`, { encoding: 'utf8', timeout: 5000 }), '').split('\n').find(l => l.startsWith('POSTGRES_USER='))
    const user = envLine ? envLine.split('=')[1] : 'postgres'
    dbs = safe(() => execSync(`docker exec ${c} psql -U ${user} -Atqc "SELECT datname FROM pg_database WHERE datistemplate=false AND datname NOT IN ('postgres','${user}')"`, { encoding: 'utf8', timeout: 6000 }), '')
  } else {
    dbs = safe(() => execSync(`docker exec ${c} sh -c 'mysql -N -e "show databases" 2>/dev/null'`, { encoding: 'utf8', timeout: 6000 }), '')
  }
  for (const db of dbs.split('\n').map(s => s.trim()).filter(Boolean)) {
    if (/^(information_schema|performance_schema|mysql|sys)$/i.test(db)) continue
    const id = `data:db:${c}:${db}`
    if (nodes.has(id)) continue
    addNode(id, { label: db, group: 'data', kind: 'data', description: `database · ${c}` })
    addLink(sv.id, id, 'contains'); dataCount++
  }
}

// (c) Cloudflare DNS zones (top-level domains bemind owns)
let zoneCount = 0
const cfOut = safe(() => execSync(`bash ${join(HOME, 'ai-stack', 'bin', 'cf.sh')} zones`, { encoding: 'utf8', timeout: 15000 }), '')
for (const line of cfOut.split('\n')) {
  const name = (line.trim().split(/\s+/)[0] || '')
  if (!name.includes('.') || /[^a-z0-9.-]/i.test(name)) continue
  const id = `domain:${name}`
  if (nodes.has(id)) { nodes.get(id).zone = true; continue }
  addNode(id, { label: name, group: 'domain', kind: 'domain', zone: true, description: `DNS zone (Cloudflare)` })
  addLink(CORE, id, 'exposes'); zoneCount++
}

// (d) GitHub org repos not cloned locally
let ghCount = 0
const localRepoLabels = new Set([...nodes.values()].filter(n => n.kind === 'repo').map(n => n.label.toLowerCase()))
const ghRepos = safe(() => JSON.parse(execSync(`gh repo list bemindlabs --limit 400 --json name,description`, { encoding: 'utf8', timeout: 30000 })), [])
for (const r of (ghRepos || [])) {
  if (!r.name || localRepoLabels.has(r.name.toLowerCase())) continue
  const id = `repo:gh/${r.name}`
  addNode(id, { label: r.name, group: 'repo', kind: 'repo', remote: true, description: `GitHub repo (not cloned) — ${(r.description || '').slice(0, 80)}` })
  addLink(CORE, id, 'structural'); ghCount++
}

// (d2) GitHub OPEN issues + PRs (pending work) — one org-wide search each, link to repo
let issueCount = 0
const repoByLabel = new Map()
for (const n of nodes.values()) if (n.kind === 'repo' && !repoByLabel.has(n.label.toLowerCase())) repoByLabel.set(n.label.toLowerCase(), n.id)
for (const [k, sub] of [['issue', 'issues'], ['pr', 'prs']]) {
  const items = safe(() => JSON.parse(execSync(`gh search ${sub} --owner=bemindlabs --state=open --limit 60 --json title,repository,number`, { encoding: 'utf8', timeout: 30000 })), [])
  for (const it of (items || [])) {
    const rn = ((it.repository && it.repository.name) || '').toLowerCase()
    const id = `${k}:${rn}#${it.number}`
    if (!it.number || nodes.has(id)) continue
    addNode(id, { label: `${k === 'pr' ? 'PR#' : '#'}${it.number} ${it.title}`.slice(0, 42), group: 'issue', kind: 'issue',
      description: `${k === 'pr' ? '🔀 open PR' : '🐛 open issue'} · ${(it.repository && it.repository.name) || '?'} #${it.number}`, text: it.title })
    addLink(repoByLabel.get(rn) || CORE, id, 'notes'); issueCount++
  }
}

// (e) tailscale serve on the srv hosts too (was: only bemindlabs)
for (const host of HOSTS) {
  if (host.type === 'mac' || !host.ssh) continue
  const s = runOn(host, `tailscale serve status`)
  for (const m of s.matchAll(/https?:\/\/([^\s]+)/g)) addDomain(m[1], { desc: `tailnet-served · ${host.name}` })
}

// (f) model -> LLM-consumer services (which service actually uses the models)
const LLM_CONSUMER = /(litellm|ai-studio|ai-console|open-?webui|rag|media-gen|growth|studio-console|ollama|inao|busaba)/i
const modelNodes = [...nodes.values()].filter(n => n.kind === 'model')
for (const sv of [...nodes.values()].filter(n => n.kind === 'service' && LLM_CONSUMER.test(n.label)))
  for (const mo of modelNodes) addLink(sv.id, mo.id, 'uses')

// (g) domain -> service (fuzzy) for domains still only tied to core
const svcNodes = [...nodes.values()].filter(n => n.kind === 'service')
for (const dom of [...nodes.values()].filter(n => n.kind === 'domain')) {
  const app = dom.label.split('.')[0].replace(/-(local|prod|dev)$/, '')
  if (app.length < 3) continue
  for (const sv of svcNodes) {
    const sn = sv.label.toLowerCase().replace(/-(app|web|db|local|service)$/g, '')
    if (sn && (sn === app || sn.includes(app) || app.includes(sn))) addLink(dom.id, sv.id, 'serves')
  }
}

// (h) workspace agents -> repos & memories in the same workspace (reduce agent leaves)
const reposByWs = {}, memsByCtx = {}
for (const n of nodes.values()) {
  if (n.kind === 'repo' && n.workspace) (reposByWs[n.workspace] = reposByWs[n.workspace] || []).push(n)
  if (n.kind === 'memory' && n.context) (memsByCtx[n.context] = memsByCtx[n.context] || []).push(n)
}
for (const n of [...nodes.values()]) {
  if (n.kind !== 'agent' || !n.workspace) continue
  for (const r of (reposByWs[n.workspace] || []).slice(0, 2)) addLink(n.id, r.id, 'works-on')
  for (const m of (memsByCtx[n.workspace.replace(/\./g, '-').toLowerCase()] || []).slice(0, 2)) addLink(n.id, m.id, 'about')
}

// ---- 6.95 remote host filesystem — repos/agents/memories on EACH remote host
// Every remote host (mac + srv) runs its own work (workspaces/repos/agents/
// .claude memories) that the bemindlabs-local harvest never sees. Survey each
// over SSH (one call), filter tool/junk dirs, and index it tagged with the host.
const RFS_JUNK = '-not -path "*/node_modules/*" -not -path "*/Library/*" -not -path "*/.nvm/*" -not -path "*/.oh-my-zsh/*" -not -path "*/.cargo/*" -not -path "*/.rustup/*" -not -path "*/.openclaw/*" -not -path "*/.gemini/*" -not -path "*/.cursor/*" -not -path "*/.codex/*" -not -path "*/.npm/*" -not -path "*/.cache/*" -not -path "*/.local/*" -not -path "*/.config/*" -not -path "*/.rbenv/*" -not -path "*/go/pkg/*"'
const rfsSurvey = (host) => {
  const roots = host.type === 'mac'
    ? '"$HOME/Workspaces" "$HOME/workspaces" "$HOME/agents" "$HOME/.claude/projects"'
    : '/root /home'
  return 'find ' + roots + ' -maxdepth 5 -type d -name .git ' + RFS_JUNK + ' 2>/dev/null | while read g; do echo "REPO|${g%/.git}"; done; '
    + 'find ' + roots + ' -maxdepth 5 -type d -name "agent-*" ' + RFS_JUNK + ' 2>/dev/null | while read a; do echo "AGENT|$a"; done; '
    + 'find ' + roots + ' -maxdepth 5 -path "*/memory/*.md" ! -name MEMORY.md ' + RFS_JUNK + ' 2>/dev/null | while read m; do echo "MEM|$m"; done'
}
const wsFromPath = (p) => { const m = p.match(/\/[Ww]orkspaces\/([^/]+)/); return m ? m[1] : null }
let macFsCount = 0
for (const host of HOSTS) {
  if (!host.ssh) continue // local (bemindlabs) already fully harvested in §1-6.9
  const fleetId = ipToFleet.get(host.ip) || `fleet:${host.name}`
  const hostWs = (ws) => {
    const wid = `ws:rfs:${host.name}:${ws}`
    if (!nodes.has(wid)) { addNode(wid, { label: ws, group: 'workspace', kind: 'workspace', host: host.name, description: `workspace · ${host.name}` }); addLink(fleetId, wid, 'contains') }
    return wid
  }
  for (const line of runOn(host, rfsSurvey(host)).split('\n')) {
    const bar = line.indexOf('|'); if (bar < 0) continue
    const t = line.slice(0, bar), p = line.slice(bar + 1)
    if (!p) continue
    const base = basename(p)
    const ws = wsFromPath(p)
    if (t === 'REPO') {
      if (!base || base.startsWith('.')) continue
      const id = `repo:${host.name}:${p}`
      if (nodes.has(id)) continue
      addNode(id, { label: base, group: 'repo', kind: 'repo', host: host.name, workspace: ws || undefined, description: `repo · ${ws || host.name}` })
      addLink(ws ? hostWs(ws) : fleetId, id, 'contains'); macFsCount++
    } else if (t === 'AGENT') {
      const nm = base.replace(/^agent-/, ''); if (!nm || nm.startsWith('.')) continue
      const id = `agent:${host.name}:${p}`
      if (nodes.has(id)) continue
      addNode(id, { label: nm, group: 'agent', kind: 'agent', host: host.name, workspace: ws || undefined, description: `agent · ${ws || host.name}` })
      addLink(ws ? hostWs(ws) : fleetId, id, 'team'); macFsCount++
    } else if (t === 'MEM') {
      const slug = base.replace(/\.md$/, ''); if (!slug) continue
      const id = `mem:${host.name}:${p}`
      if (nodes.has(id)) continue
      addNode(id, { label: slug, group: 'memory-project', kind: 'memory', host: host.name, context: host.name, description: `memory · ${host.name}` })
      addLink(fleetId, id, 'remembers'); macFsCount++
    }
  }
}

// ---- 7. cross-links by mention (memory -> ws/agent/fleet) ----------------
const memNodes = [...nodes.values()].filter(n => n.kind === 'memory')
for (const mem of memNodes) {
  const hay = ' ' + (mem.__scan || (mem.label + ' ' + mem.description)).toLowerCase() + ' '
  // workspaces (distinctive names only: >=4 chars, and hyphen/dot or unique)
  for (const { id, name } of workspaceIds) {
    if (name.length < 4) continue
    if (name === 'bwoc') { if (hay.includes(' bwoc')) addLink(mem.id, id, 'about'); continue }
    if (hay.includes(name.toLowerCase())) addLink(mem.id, id, 'about')
  }
  // agents (word-boundary for the short/distinctive names)
  for (const { id, short } of agentIds) {
    if (hay.includes('agent-' + short) || (short.length >= 4 && new RegExp(`\\b${short}\\b`).test(hay)))
      addLink(mem.id, id, 'about')
  }
  // fleet hosts
  for (const { id, host } of fleetHosts) {
    if (host.length >= 5 && hay.includes(host.toLowerCase())) addLink(mem.id, id, 'about')
  }
}

// tether any orphan memory to core so nothing floats away
const degree = {}
for (const l of links) { degree[l.source] = (degree[l.source] || 0) + 1; degree[l.target] = (degree[l.target] || 0) + 1 }
for (const mem of memNodes) if (!degree[mem.id]) addLink(CORE, mem.id, 'structural')

// ---- finalize ------------------------------------------------------------
const cleanNodes = [...nodes.values()].map(({ __links, __scan, ...n }) => {
  n.degree = degree[n.id] || 0
  return n
})
// recompute degree including tether links added above
const deg2 = {}
for (const l of links) { deg2[l.source] = (deg2[l.source] || 0) + 1; deg2[l.target] = (deg2[l.target] || 0) + 1 }
for (const n of cleanNodes) n.degree = deg2[n.id] || 0

// mark nodes whose OWN data changed vs the previous harvest → they emit light in
// the graph. No baseline (first run) = mark nothing (avoid lighting up everything).
const nodeSig = (n) => [n.label, n.description, n.commits, n.sha, n.image, n.ports, n.ago, n.memType].join('§')
let changedCount = 0
let prevSig = null, prevMeta = null
try {
  const prev = JSON.parse(readFileSync(OUT, 'utf8'))
  prevSig = new Map(prev.nodes.map(n => [n.id, nodeSig(n)]))
  prevMeta = new Map(prev.nodes.map(n => [n.id, { label: n.label, group: n.group, host: n.host }]))
} catch { prevSig = null }
const added = [], changedNodes = []
if (prevSig) for (const n of cleanNodes) {
  if (!prevSig.has(n.id)) { n.changed = true; changedCount++; added.push(n) }
  else if (prevSig.get(n.id) !== nodeSig(n)) { n.changed = true; changedCount++; changedNodes.push(n) }
}
// removed = ids present last harvest but gone now (services stopped, repos deleted…)
const removed = []
if (prevMeta) { const cur = new Set(cleanNodes.map(n => n.id)); for (const [id, m] of prevMeta) if (!cur.has(id)) removed.push({ id, ...m }) }
// write a change summary for the daily digest / alerts
const summ = (arr) => { const b = {}; for (const n of arr) b[n.group] = (b[n.group] || 0) + 1; return b }
const pick = (n) => ({ id: n.id, label: n.label, group: n.group, host: n.host, description: n.description })
try {
  writeFileSync(join(HERE, '..', 'src', 'data', 'changes.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), hasBaseline: !!prevSig,
    added: { count: added.length, byGroup: summ(added), items: added.slice(0, 50).map(pick) },
    changed: { count: changedNodes.length, byGroup: summ(changedNodes), items: changedNodes.slice(0, 50).map(pick) },
    removed: { count: removed.length, byGroup: summ(removed), items: removed.slice(0, 50) },
  }, null, 2))
} catch { /* noop */ }

const byGroup = {}
for (const n of cleanNodes) byGroup[n.group] = (byGroup[n.group] || 0) + 1

const graph = {
  generatedAt: new Date().toISOString(),
  stats: {
    nodes: cleanNodes.length,
    links: links.length,
    byGroup,
    sources: {
      memories: memNodes.length,
      workspaces: workspaceIds.length,
      agents: agentIds.length + macAgentCount + wsAgentCount,
      fleet: fleetHosts.length,
      repos: repoCount,
      commits: commitCount,
      tags: tagCount,
      services: serviceCount,
      crons: cronCount + timerCount,
      notes: noteCount,
      models: modelCount,
      domains: domainCount,
      mcp: mcpCount,
      data: dataCount,
      issues: issueCount,
      macFs: macFsCount,
      changed: changedCount,
      zones: zoneCount,
      ghRepos: ghCount,
      hosts: HOSTS.length,
    },
  },
  nodes: cleanNodes,
  links,
}

writeFileSync(OUT, JSON.stringify(graph, null, 2))
console.log(`🧠 harvested → ${OUT}`)
console.log(`   ${cleanNodes.length} nodes · ${links.length} links`)
console.log(`   sources:`, graph.stats.sources)
console.log(`   groups :`, byGroup)
