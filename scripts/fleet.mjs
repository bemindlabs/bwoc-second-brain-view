// fleet.mjs — resolve the fleet topology LIVE, never hardcoded.
//
// Hosts (name / ip / os / online) come from `tailscale status --json` at run
// time, so there are no baked-in IPs or hostnames. The one thing tailscale
// can't tell us — the ssh *login user* per host — lives in fleet.config.json
// (gitignored, owner-only). No config file → local-only harvest, still works.
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOME = homedir()

export function loadFleetConfig() {
  try {
    return JSON.parse(readFileSync(join(HERE, '..', 'fleet.config.json'), 'utf8'))
  } catch {
    return {}
  }
}

function tailscaleStatus() {
  try {
    return JSON.parse(execSync('tailscale status --json', { encoding: 'utf8', timeout: 8000 }))
  } catch {
    return null
  }
}

const osType = (os) => (/mac|darwin/i.test(os || '') ? 'mac' : 'linux')
const dnsShort = (d) => (d || '').replace(/\.$/, '').split('.')[0]

// The machine we're running on, resolved from tailscale Self.
// → { name, ip, type, dns, baseUrl }
export function getSelf() {
  const cfg = loadFleetConfig()
  const port = Number(process.env.BRAIN_PORT || cfg.port || 30600)
  const ts = tailscaleStatus()
  if (ts?.Self) {
    const s = ts.Self
    const dns = (s.DNSName || '').replace(/\.$/, '')
    return {
      name: s.HostName || 'local',
      ip: (s.TailscaleIPs || [])[0] || null,
      type: osType(s.OS),
      dns: dns || null,
      baseUrl: dns ? `https://${dns}:${port}` : null,
    }
  }
  return { name: 'local', ip: null, type: 'linux', dns: null, baseUrl: null }
}

// Harvest fleet. Local (self) is always included. Remote hosts are added only
// when opts.remote is true AND we have an ssh login user for them in the
// config — hosts without known creds are skipped, never guessed.
// → [{ name, ssh: 'user@ip' | null, type, ip }]
export function getFleet({ remote = false } = {}) {
  const cfg = loadFleetConfig()
  const sshUsers = cfg.sshUsers || {}
  const ts = tailscaleStatus()
  const hosts = []

  const self = ts?.Self
  hosts.push(self
    ? { name: self.HostName || 'local', ssh: null, type: osType(self.OS), ip: (self.TailscaleIPs || [])[0] || null }
    : { name: 'local', ssh: null, type: 'linux', ip: null })

  if (remote && ts?.Peer) {
    for (const k in ts.Peer) {
      const p = ts.Peer[k]
      if (!p.Online) continue
      if (!/linux|mac|darwin/i.test(p.OS || '')) continue // only shell-capable hosts
      const ip = (p.TailscaleIPs || [])[0]
      if (!ip) continue
      const short = dnsShort(p.DNSName) || p.HostName
      const user = sshUsers[short] || sshUsers[p.HostName] || sshUsers[ip]
      if (!user) continue // no creds → skip, don't guess
      hosts.push({ name: p.HostName || short, ssh: `${user}@${ip}`, type: osType(p.OS), ip })
    }
  }
  return hosts
}

export function getSshKey() {
  const cfg = loadFleetConfig()
  return join(HOME, '.ssh', cfg.sshKey || 'id_rsa')
}
