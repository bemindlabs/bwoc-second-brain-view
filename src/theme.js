// Visual identity for every node group in the neural brain.
export const GROUPS = {
  core:               { color: '#ffd479', label: 'สมอง (core)',     glow: 2.4 },
  fleet:              { color: '#ff6b6b', label: 'Fleet (servers)',  glow: 1.7 },
  agent:              { color: '#4ade80', label: 'AI Agents',        glow: 1.5 },
  workspace:          { color: '#a78bfa', label: 'Workspaces',       glow: 1.3 },
  repo:               { color: '#fb923c', label: 'Repos (git)',      glow: 1.2 },
  commit:             { color: '#5eead4', label: 'Commits',          glow: 0.7 },
  service:            { color: '#2dd4bf', label: 'Services (live)',   glow: 1.5 },
  cron:               { color: '#f0abfc', label: 'Cron / timers',     glow: 1.1 },
  model:              { color: '#84cc16', label: 'AI models',         glow: 1.4 },
  mcp:                { color: '#22d3ee', label: 'MCP tools',          glow: 1.4 },
  data:               { color: '#fcd34d', label: 'Data stores',        glow: 1.2 },
  issue:              { color: '#fda4af', label: 'Issues / PRs',        glow: 0.9 },
  domain:             { color: '#a5f3fc', label: 'Domains / web',     glow: 1.4 },
  note:               { color: '#64748b', label: 'Notes',            glow: 0.7 },
  session:            { color: '#facc15', label: 'Sessions',         glow: 1.2 },
  'memory-project':   { color: '#38bdf8', label: 'Memory · project', glow: 1.1 },
  'memory-feedback':  { color: '#fb7185', label: 'Memory · feedback',glow: 1.1 },
  'memory-user':      { color: '#f472b6', label: 'Memory · user',    glow: 1.1 },
  'memory-reference': { color: '#94a3b8', label: 'Memory · reference',glow: 1.0 },
}

export const groupColor = (g) => (GROUPS[g] || { color: '#7dd3fc' }).color
export const groupGlow = (g) => (GROUPS[g] || { glow: 1 }).glow

export function hexToRgba(hex, a = 1) {
  const h = hex.replace('#', '')
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${a})`
}
