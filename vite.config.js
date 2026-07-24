import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { getSelf } from './scripts/fleet.mjs'

// tailnet-only per PORTS.md: bind the tailscale IP directly (not 0.0.0.0),
// so LAN is blocked by design and the whole fleet reaches it over the tailnet.
// Host + tailnet DNS resolve live from `tailscale status` (see scripts/fleet.mjs);
// nothing is hardcoded. Falls back to env / 0.0.0.0 off-tailnet.
const self = getSelf()
const HOST = process.env.BRAIN_HOST || self.ip || '0.0.0.0'
const PORT = Number(process.env.BRAIN_PORT || 30600)
// allow the tailnet MagicDNS hostname through Vite's host check
const ALLOWED = ['.ts.net', self.dns].filter(Boolean)

// HTTPS via the tailscale-issued cert (valid Let's Encrypt for *.ts.net).
// A secure context is required for webcam / getUserMedia (camera gestures).
// Falls back to http if the cert files are missing.
let https
try {
  https = {
    cert: fs.readFileSync(path.resolve('.certs/app.crt')),
    key: fs.readFileSync(path.resolve('.certs/app.key')),
  }
} catch { https = undefined }

export default defineConfig({
  plugins: [react()],
  server: { host: HOST, port: PORT, strictPort: true, allowedHosts: ALLOWED, https },
  preview: { host: HOST, port: PORT, strictPort: true, allowedHosts: ALLOWED, https },
})
