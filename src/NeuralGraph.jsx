import { useEffect, useRef } from 'react'
import { groupColor, groupGlow, hexToRgba } from './theme.js'

// A self-contained canvas neural graph: force layout + glow + flowing signals.
export default function NeuralGraph({ graph, selected, onSelect, hidden, query, focusGroup, onFocusGroup, pathNodeSet, pathEdgeSet, hopDepth, sphere, brain, autoRotate, apiRef }) {
  const canvasRef = useRef(null)
  const stateRef = useRef(null)
  // keep latest props reachable from the animation loop without re-subscribing
  const propsRef = useRef({ selected, onSelect, hidden, query, focusGroup, onFocusGroup, pathNodeSet, pathEdgeSet, hopDepth })
  propsRef.current = { selected, onSelect, hidden, query, focusGroup, onFocusGroup, pathNodeSet, pathEdgeSet, hopDepth, sphere, brain, autoRotate }

  // when the selection changes, ask the animation loop to fly the camera to it
  useEffect(() => {
    const st = stateRef.current
    if (st && selected) st.focusTarget = st.byId.get(selected.id) || null
  }, [selected])

  // when the visible set changes (legend SOLO / show-all), reframe the camera to
  // fit only the surviving nodes — but not during the intro auto-fit on first load.
  useEffect(() => {
    const st = stateRef.current
    if (st && st.introDone) st.refitTarget = performance.now()
  }, [hidden])

  // ---- build simulation state once per graph ----
  useEffect(() => {
    const rnd = mulberry32(42)
    const nodes = graph.nodes.map((n, i) => {
      const a = (i / graph.nodes.length) * Math.PI * 2
      const r = n.kind === 'core' ? 0 : 120 + rnd() * 260
      return {
        ...n,
        x: Math.cos(a) * r + (rnd() - 0.5) * 60,
        y: Math.sin(a) * r + (rnd() - 0.5) * 60,
        vx: 0, vy: 0,
        radius: nodeRadius(n),
        pulse: rnd() * Math.PI * 2,
        zsign: rnd() < 0.5 ? -1 : 1, // front/back of the sphere shell in 3D mode
        _px: 0, _py: 0, _pscale: 1, _depth: 0,
      }
    })
    const byId = new Map(nodes.map(n => [n.id, n]))
    const links = graph.links
      .map(l => ({ ...l, s: byId.get(l.source), t: byId.get(l.target), phase: rnd() }))
      .filter(l => l.s && l.t)
    const neighbors = new Map(nodes.map(n => [n.id, new Set()]))
    for (const l of links) { neighbors.get(l.source).add(l.target); neighbors.get(l.target).add(l.source) }

    stateRef.current = {
      nodes, links, byId, neighbors,
      view: { x: 0, y: 0, k: 1 }, // world->screen: screen = (world*k) + offset + center
      alpha: 1, hover: null, drag: null, dpr: 1, w: 0, h: 0, t: 0,
      pointers: new Map(), pinchDist: 0, focusTarget: null,
      refitTarget: null, introDone: false,
      rot: { x: 0.32, y: 0 }, // 3D sphere rotation (radians)
    }
  }, [graph])

  // ---- main loop + interaction ----
  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    let raf

    const resize = () => {
      const st = stateRef.current
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      st.dpr = dpr; st.w = window.innerWidth; st.h = window.innerHeight
      canvas.width = st.w * dpr; canvas.height = st.h * dpr
      canvas.style.width = st.w + 'px'; canvas.style.height = st.h + 'px'
    }
    resize()
    window.addEventListener('resize', resize)

    // ease the view to frame the whole graph during the intro, then lock.
    const computeFit = (st) => {
      const hiddenSet = propsRef.current.hidden
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0
      for (const n of st.nodes) {
        if (hiddenSet.has(n.group)) continue
        minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y); count++
      }
      // degenerate case (everything hidden): frame all nodes so we never divide by
      // an empty/Infinity box.
      if (count === 0) {
        for (const n of st.nodes) { minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y) }
      }
      const gw = maxX - minX || 1, gh = maxY - minY || 1
      const k = Math.min(st.w / (gw + 180), st.h / (gh + 180), 1.2)
      return { k, x: -((minX + maxX) / 2) * k, y: -((minY + maxY) / 2) * k }
    }

    const worldToScreen = (st, x, y) => ({
      x: x * st.view.k + st.view.x + st.w / 2,
      y: y * st.view.k + st.view.y + st.h / 2,
    })
    const screenToWorld = (st, sx, sy) => ({
      x: (sx - st.w / 2 - st.view.x) / st.view.k,
      y: (sy - st.h / 2 - st.view.y) / st.view.k,
    })

    // ---------- physics ----------
    const step = (st) => {
      // once the layout has settled and nothing is being dragged, skip the
      // O(n²) physics entirely — the draw loop still animates pulse + signals,
      // so it stays "alive" while steady-state CPU drops to near zero.
      if (st.alpha <= 0.052 && !st.drag) return
      const { nodes, links } = st
      const REPULSE = 4200, SPRING = 0.026, CENTER = 0.013, VMAX = 24
      const a = st.alpha
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]
        if (n.kind === 'core') { n.x = 0; n.y = 0; n.vx = 0; n.vy = 0; continue }
        for (let j = i + 1; j < nodes.length; j++) {
          const m = nodes[j]
          let dx = n.x - m.x, dy = n.y - m.y
          let d2 = dx * dx + dy * dy || 0.01
          if (d2 > 90000) continue
          const f = (REPULSE / d2) * a
          const d = Math.sqrt(d2)
          const fx = (dx / d) * f, fy = (dy / d) * f
          n.vx += fx; n.vy += fy
          if (m.kind !== 'core') { m.vx -= fx; m.vy -= fy }
        }
      }
      for (const l of links) {
        const s = l.s, t = l.t
        let dx = t.x - s.x, dy = t.y - s.y
        const d = Math.sqrt(dx * dx + dy * dy) || 0.01
        const rest = l.kind === 'history' ? 46 : l.kind === 'hosts' ? 78
          : l.kind === 'wikilink' ? 90 : l.kind === 'contains' ? 100 : 150
        const f = (d - rest) * SPRING * a
        const fx = (dx / d) * f, fy = (dy / d) * f
        if (s.kind !== 'core') { s.vx += fx; s.vy += fy }
        if (t.kind !== 'core') { t.vx -= fx; t.vy -= fy }
      }
      for (const n of nodes) {
        if (n.kind === 'core' || n === st.drag) continue
        n.vx -= n.x * CENTER * a
        n.vy -= n.y * CENTER * a
        n.vx *= 0.86; n.vy *= 0.86
        // clamp speed so low-degree nodes never fling out of frame
        const sp = Math.hypot(n.vx, n.vy)
        if (sp > VMAX) { n.vx = n.vx / sp * VMAX; n.vy = n.vy / sp * VMAX }
        n.x += n.vx; n.y += n.vy
      }
      st.alpha += (0.05 - st.alpha) * 0.02 // decay toward a gentle "alive" floor
    }

    // ---------- render ----------
    const draw = () => {
      const st = stateRef.current
      const p = propsRef.current
      st.t += 0.016
      step(st)
      // ease-to-fit during the first ~4.5s (until the user takes control)
      if (st.t < 4.5 && !st.userMoved && !p.sphere) {
        const f = computeFit(st)
        st.view.k += (f.k - st.view.k) * 0.09
        st.view.x += (f.x - st.view.x) * 0.09
        st.view.y += (f.y - st.view.y) * 0.09
      } else if (!st.introDone) {
        // intro auto-fit has finished — arm the [hidden] reframe effect.
        st.introDone = true
      }
      // reframe: ease the camera to fit only the currently-visible nodes on
      // legend SOLO / show-all (mirrors the intro fit's 0.09 lerp).
      if (st.refitTarget && !p.sphere) {
        const f = computeFit(st)
        st.view.k += (f.k - st.view.k) * 0.09
        st.view.x += (f.x - st.view.x) * 0.09
        st.view.y += (f.y - st.view.y) * 0.09
        if (Math.abs(f.x - st.view.x) < 1 && Math.abs(f.y - st.view.y) < 1 && Math.abs(f.k - st.view.k) < 0.005) st.refitTarget = null
      }
      // fly-to: ease the camera to center the selected/deep-linked/chip node
      if (st.focusTarget && !p.sphere) {
        st.userMoved = true // yield the intro fit to this focus move
        const tgt = st.focusTarget
        const targetK = Math.max(st.view.k, st.view.k < 0.9 ? 1.1 : st.view.k)
        const wantX = -tgt.x * targetK
        const wantY = -tgt.y * targetK
        st.view.k += (targetK - st.view.k) * 0.12
        st.view.x += (wantX - st.view.x) * 0.12
        st.view.y += (wantY - st.view.y) * 0.12
        if (Math.abs(wantX - st.view.x) < 1 && Math.abs(wantY - st.view.y) < 1) st.focusTarget = null
      }

      const { dpr, w, h } = st
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      ctx.fillStyle = '#05060a'; ctx.fillRect(0, 0, w, h)

      // subtle vignette backdrop
      const grad = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7)
      grad.addColorStop(0, 'rgba(30,40,70,0.25)')
      grad.addColorStop(1, 'rgba(5,6,10,0)')
      ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h)

      const hiddenSet = p.hidden
      const q = (p.query || '').trim().toLowerCase()
      const sel = p.selected
      const fg = p.focusGroup
      const pNodes = p.pathNodeSet, pEdges = p.pathEdgeSet
      const pathActive = !!pNodes
      const focus = sel || st.hover
      const hopDepth = p.hopDepth || 1
      // depth-aware neighborhood: a Map<id, ringDistance> out to hopDepth plus a
      // reach Set of every id within it. Cached on st keyed by focus+depth so the
      // BFS runs only when selection or depth changes, never per frame.
      let focusRings = null, focusReach = null
      if (focus) {
        const ringKey = focus.id + '@' + hopDepth
        if (st._ringKey === ringKey && st._rings) {
          focusRings = st._rings; focusReach = st._reach
        } else {
          focusRings = new Map()
          focusReach = new Set([focus.id])
          if (hopDepth === 1) {
            // short-circuit: reuse the existing 1-hop Set, ring distance = 1
            const one = st.neighbors.get(focus.id)
            if (one) for (const id of one) { focusRings.set(id, 1); focusReach.add(id) }
          } else {
            let frontier = [focus.id]
            for (let d = 1; d <= hopDepth; d++) {
              const next = []
              for (const cur of frontier) {
                const adj = st.neighbors.get(cur)
                if (!adj) continue
                for (const id of adj) {
                  if (focusReach.has(id)) continue
                  focusReach.add(id); focusRings.set(id, d); next.push(id)
                }
              }
              frontier = next
            }
          }
          st._ringKey = ringKey; st._rings = focusRings; st._reach = focusReach
        }
      }
      const isDim = (n) => {
        if (pathActive) return !pNodes.has(n.id)
        if (fg && !inFocusGroup(n, fg)) return true
        if (hiddenSet.has(n.group)) return true
        if (q && !(n.label || '').toLowerCase().includes(q) && !(n.description || '').toLowerCase().includes(q)) return true
        if (focus && n.id !== focus.id && !(focusReach && focusReach.has(n.id))) return true
        return false
      }

      // ---- projection pre-pass: cache each node's screen pos, size scale, depth ----
      // 2D = flat pan/zoom; sphere = nodes on a rotating 3D shell with perspective.
      const sph = p.sphere
      if (sph) {
        if (p.autoRotate !== false && !st.drag && st.pointers.size === 0) st.rot.y += 0.0035 // gentle auto-spin (pausable)
        let maxR = 1
        for (const n of st.nodes) { const rr = Math.hypot(n.x, n.y); if (rr > maxR) maxR = rr }
        const cy = Math.cos(st.rot.y), syr = Math.sin(st.rot.y)
        const cx = Math.cos(st.rot.x), sxr = Math.sin(st.rot.x)
        const focal = maxR * 2.4
        const brn = p.brain
        for (const n of st.nodes) {
          const rr = Math.hypot(n.x, n.y)
          const z0 = n.kind === 'core' ? 0 : n.zsign * Math.sqrt(Math.max(0, maxR * maxR - rr * rr))
          // base sphere-shell coords, optionally deformed into a brain shape
          let bx = n.x, by = n.y, bz = z0
          if (brn && n.kind !== 'core') {
            by *= 0.7                                   // flatter top-to-bottom
            bz *= 1.38                                  // longer front-to-back
            if (n.kind === 'fleet') {
              // core + fleet hosts = the central "brain stem" spine between the hemispheres
              bx *= 0.12; bz *= 0.45
            } else {
              bx += n.x >= 0 ? maxR * 0.1 : -maxR * 0.1 // longitudinal fissure → two hemispheres
              const wr = 1 + 0.08 * Math.sin(by * 0.055) * Math.cos(bz * 0.05) // gyri wrinkle
              bx *= wr; bz *= wr
            }
          }
          let rx = bx * cy + bz * syr
          let rz = -bx * syr + bz * cy
          const ry = by * cx - rz * sxr
          rz = by * sxr + rz * cx
          const persp = focal / (focal + rz)
          n._depth = rz; n._pscale = persp
          n._df = Math.max(0.32, 1 - ((rz + maxR) / (2 * maxR)) * 0.62) // back nodes dimmer
          n._px = rx * persp * st.view.k + st.view.x + st.w / 2
          n._py = ry * persp * st.view.k + st.view.y + st.h / 2
        }
      } else {
        for (const n of st.nodes) {
          n._px = n.x * st.view.k + st.view.x + st.w / 2
          n._py = n.y * st.view.k + st.view.y + st.h / 2
          n._pscale = 1; n._depth = 0; n._df = 1
        }
      }

      // ---- edges + flowing signals ----
      for (const l of st.links) {
        if (hiddenSet.has(l.s.group) || hiddenSet.has(l.t.group)) continue
        const a = { x: l.s._px, y: l.s._py }
        const b = { x: l.t._px, y: l.t._py }
        if ((a.x < 0 && b.x < 0) || (a.x > st.w && b.x > st.w) || (a.y < 0 && b.y < 0) || (a.y > st.h && b.y > st.h)) continue
        const outOfGroup = fg && (!inFocusGroup(l.s, fg) || !inFocusGroup(l.t, fg))
        // active when it touches the focus, or (for 2/3-hop) both endpoints are within reach
        let active = focus && (l.source === focus.id || l.target === focus.id
          || (focusReach && focusReach.has(l.source) && focusReach.has(l.target)))
        let dim = outOfGroup || (focus && !active)
        if (pathActive) {
          const onPath = pEdges.has([l.source, l.target].sort().join('|'))
          active = onPath
          dim = !onPath
        }
        const changedEdge = l.s.changed || l.t.changed
        const col = changedEdge && !dim ? '#fbbf24' : groupColor(l.t.group)
        ctx.strokeStyle = hexToRgba(col, dim ? 0.04 : changedEdge ? 0.4 : active ? 0.5 : 0.14)
        ctx.lineWidth = changedEdge && !dim ? 1.2 : active ? 1.6 : 0.7
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()

        // signal particle traveling source->target
        if (!dim && st.view.k > 0.35) {
          const speed = l.kind === 'orchestrates' ? 0.5 : 0.28
          const tt = (st.t * speed + l.phase) % 1
          const px = a.x + (b.x - a.x) * tt, py = a.y + (b.y - a.y) * tt
          const pr = active ? 2.6 : 1.6
          ctx.beginPath()
          ctx.fillStyle = hexToRgba(col, active ? 0.95 : 0.55)
          ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill()
        }
      }

      // ---- nodes ----
      // hoist label text state out of the per-node loop
      let lastFont = ''
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)'
      // in sphere mode draw back-to-front so near nodes overlap far ones
      const drawOrder = sph ? [...st.nodes].sort((a, b) => b._depth - a._depth) : st.nodes
      for (const n of drawOrder) {
        const s = { x: n._px, y: n._py }
        const M = 140; if (s.x < -M || s.x > st.w + M || s.y < -M || s.y > st.h + M) continue
        const dim = isDim(n)
        const col = groupColor(n.group)
        const df = n._df
        const base = n.radius * Math.min(st.view.k, 1.6) * n._pscale
        const pulse = 1 + Math.sin(st.t * 1.6 + n.pulse) * 0.12
        const r = Math.max(2, base * pulse)
        const glow = groupGlow(n.group)
        const isFocus = focus && n.id === focus.id

        // per-ring falloff: closer rings glow brighter, farther rings dimmer.
        // ring 1 → factor ~1, ring hopDepth → factor ~0.45. depth 1 stays ~1.
        let ringFactor = 1
        if (!dim && !isFocus && focusRings && focusRings.has(n.id)) {
          const ring = focusRings.get(n.id)
          ringFactor = 1 - ((ring - 1) / hopDepth) * 0.55
        }

        // glow halo — cached sprite (much cheaper than per-frame gradients)
        const halo = r * (4 + glow)
        ctx.globalAlpha = (dim ? 0.12 : ringFactor) * df
        ctx.drawImage(glowSprite(col), s.x - halo, s.y - halo, halo * 2, halo * 2)
        ctx.globalAlpha = 1

        // core body
        ctx.beginPath()
        ctx.fillStyle = dim ? hexToRgba(col, 0.22 * df) : hexToRgba(col, 0.95 * ringFactor * df)
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill()
        if (isFocus) {
          // the active node (hover / camera pointer / selected) blinks with light
          const blink = 0.45 + 0.55 * Math.sin(st.t * 7)
          const bhalo = r * 6
          ctx.globalAlpha = 0.25 + 0.55 * blink
          ctx.drawImage(glowSprite(col), s.x - bhalo, s.y - bhalo, bhalo * 2, bhalo * 2)
          ctx.globalAlpha = 1
          ctx.strokeStyle = hexToRgba('#ffffff', 0.5 + 0.5 * blink)
          ctx.lineWidth = 1.6 + blink
          ctx.beginPath(); ctx.arc(s.x, s.y, r + 3 + blink * 3, 0, Math.PI * 2); ctx.stroke()
        }

        // changed-since-last-harvest → emit a warm gold ripple + glow at this part of the net
        if (n.changed && !dim) {
          const rip = (st.t * 0.5 + n.pulse) % 1
          ctx.strokeStyle = hexToRgba('#fbbf24', (1 - rip) * 0.6 * df)
          ctx.lineWidth = 2
          ctx.beginPath(); ctx.arc(s.x, s.y, r + rip * 26, 0, Math.PI * 2); ctx.stroke()
          ctx.globalAlpha = (0.25 + 0.35 * Math.abs(Math.sin(st.t * 3 + n.pulse))) * df
          const gh = r * 5
          ctx.drawImage(glowSprite('#fbbf24'), s.x - gh, s.y - gh, gh * 2, gh * 2)
          ctx.globalAlpha = 1
        }

        // labels: core, fleet, agents always; others when zoomed / focused
        const showLabel = !dim && (n.kind === 'core' || n.kind === 'fleet' || n.kind === 'agent'
          || st.view.k > 0.9 || isFocus || (focusReach && focusReach.has(n.id))
          || (pathActive && pNodes.has(n.id)))
        if (showLabel) {
          const font = n.kind === 'core' ? FONT_CORE : (n.kind === 'fleet' || n.kind === 'agent') ? FONT_MID : FONT_SM
          if (font !== lastFont) { ctx.font = font; lastFont = font }
          ctx.fillStyle = hexToRgba('#e8eefc', isFocus ? 1 : 0.82)
          const label = truncate(n.label, 26)
          const ly = s.y + r + 3
          ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)'
          ctx.strokeText(label, s.x, ly)
          ctx.fillText(label, s.x, ly)
        }
      }
    }

    const loop = () => { draw(); raf = requestAnimationFrame(loop) }
    loop()

    // ---------- interaction ----------
    // pick in screen space using the cached projected positions (works for 2D + sphere)
    const pickNode = (sx, sy) => {
      const st = stateRef.current
      let best = null, bestD = Infinity
      for (const n of st.nodes) {
        if (propsRef.current.hidden.has(n.group)) continue
        const dx = n._px - sx, dy = n._py - sy
        const d = dx * dx + dy * dy
        const hitR = n.radius * (n._pscale || 1) * Math.min(st.view.k, 1.6) + 11
        if (d < hitR * hitR && d < bestD) { best = n; bestD = d }
      }
      return best
    }

    const onDown = (e) => {
      canvas.setPointerCapture(e.pointerId)
      const st = stateRef.current
      st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (st.pointers.size === 1) {
        // sphere mode: background drag rotates the globe (don't grab a node to move)
        const n = propsRef.current.sphere ? null : pickNode(e.clientX, e.clientY)
        st.drag = n
        st.dragMoved = false
        st.panLast = { x: e.clientX, y: e.clientY }
        if (n) st.alpha = Math.max(st.alpha, 0.3)
      } else if (st.pointers.size === 2) {
        const pts = [...st.pointers.values()]
        st.pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
        st.drag = null
      }
    }
    const onMove = (e) => {
      const st = stateRef.current
      if (st.pointers.has(e.pointerId)) st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

      if (st.pointers.size === 2) { // pinch zoom
        const pts = [...st.pointers.values()]
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
        const cx = (pts[0].x + pts[1].x) / 2, cy = (pts[0].y + pts[1].y) / 2
        if (st.pinchDist) { zoomAt(st, cx, cy, d / st.pinchDist); st.userMoved = true }
        st.pinchDist = d
        return
      }
      if (st.pointers.size === 1 && st.panLast) {
        const dx = e.clientX - st.panLast.x, dy = e.clientY - st.panLast.y
        if (Math.abs(dx) + Math.abs(dy) > 2) st.dragMoved = true
        if (st.drag) {
          const w0 = screenToWorld(st, e.clientX, e.clientY)
          st.drag.x = w0.x; st.drag.y = w0.y; st.drag.vx = 0; st.drag.vy = 0
        } else if (propsRef.current.sphere) {
          st.rot.y += dx * 0.006
          st.rot.x = Math.max(-1.45, Math.min(1.45, st.rot.x + dy * 0.006))
        } else {
          st.view.x += dx; st.view.y += dy; st.userMoved = true
        }
        st.panLast = { x: e.clientX, y: e.clientY }
        return
      }
      // hover
      st.hover = pickNode(e.clientX, e.clientY)
      canvas.style.cursor = st.hover ? 'pointer' : 'grab'
    }
    const onUp = (e) => {
      const st = stateRef.current
      const wasDrag = st.dragMoved
      const node = st.drag
      st.pointers.delete(e.pointerId)
      if (st.pointers.size < 2) st.pinchDist = 0
      if (st.pointers.size === 0) {
        st.panLast = null
        if (!wasDrag) { // treat as click/tap
          const hit = pickNode(e.clientX, e.clientY)
          if (hit && e.shiftKey && (hit.kind === 'fleet' || hit.kind === 'workspace')) {
            propsRef.current.onFocusGroup({ kind: hit.kind, name: hit.label })
            st.focusTarget = hit
          } else {
            if (!hit && propsRef.current.focusGroup) propsRef.current.onFocusGroup(null)
            propsRef.current.onSelect(hit || null)
          }
        }
        st.drag = null
      }
    }
    const zoomAt = (st, sx, sy, factor) => {
      const before = screenToWorld(st, sx, sy)
      st.view.k = Math.max(0.15, Math.min(6, st.view.k * factor))
      const after = screenToWorld(st, sx, sy)
      st.view.x += (after.x - before.x) * st.view.k
      st.view.y += (after.y - before.y) * st.view.k
    }
    const onWheel = (e) => {
      e.preventDefault()
      const st = stateRef.current
      st.userMoved = true
      zoomAt(st, e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015))
    }

    // double-click a fleet/workspace node → enter isolate/focus mode
    const onDbl = (e) => {
      const hit = pickNode(e.clientX, e.clientY)
      if (hit && (hit.kind === 'fleet' || hit.kind === 'workspace')) {
        propsRef.current.onFocusGroup({ kind: hit.kind, name: hit.label })
        stateRef.current.focusTarget = hit
      }
    }

    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('dblclick', onDbl)

    // imperative handle so external drivers (camera gestures) can rotate/zoom/click
    if (apiRef) apiRef.current = {
      rotate: (dx, dy) => {
        const st = stateRef.current; if (!st) return
        st.userMoved = true; st.rot.y += dx
        st.rot.x = Math.max(-1.45, Math.min(1.45, st.rot.x + dy))
      },
      zoom: (factor) => { const st = stateRef.current; if (st) zoomAt(st, st.w / 2, st.h / 2, factor) },
      tapAt: (sx, sy) => { const n = pickNode(sx, sy); propsRef.current.onSelect(n || null) },
      hoverAt: (sx, sy) => { const st = stateRef.current; if (st) st.hover = pickNode(sx, sy) }, // node under the camera pointer → blinks
      size: () => { const st = stateRef.current; return st ? { w: st.w, h: st.h } : { w: 0, h: 0 } },
    }

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onUp)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('dblclick', onDbl)
    }
  }, [graph])

  return <canvas ref={canvasRef} />
}

// cache one radial-glow sprite per colour so we drawImage instead of
// rebuilding a gradient for every node on every frame.
const _glowCache = new Map()
function glowSprite(hex) {
  let c = _glowCache.get(hex)
  if (c) return c
  const S = 128
  c = document.createElement('canvas'); c.width = S; c.height = S
  const g = c.getContext('2d')
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2)
  grad.addColorStop(0, hexToRgba(hex, 0.55))
  grad.addColorStop(0.5, hexToRgba(hex, 0.14))
  grad.addColorStop(1, hexToRgba(hex, 0))
  g.fillStyle = grad; g.fillRect(0, 0, S, S)
  _glowCache.set(hex, c)
  return c
}

// cached font shorthands so the label loop never re-parses the ctx.font string
const FONT_CORE = '700 15px ui-sans-serif, system-ui, "Noto Sans Thai", sans-serif'
const FONT_MID = '500 12px ui-sans-serif, system-ui, "Noto Sans Thai", sans-serif'
const FONT_SM = '500 11px ui-sans-serif, system-ui, "Noto Sans Thai", sans-serif'

function nodeRadius(n) {
  if (n.kind === 'core') return 16
  if (n.kind === 'fleet') return n.self ? 11 : 8
  if (n.kind === 'agent') return 8
  if (n.kind === 'workspace') return 7
  if (n.kind === 'repo') return 5 + Math.min(5, Math.log10((n.commits || 1) + 1) * 2.4) // bigger = more history
  if (n.kind === 'commit') return n.fresh ? 3 : 2.2
  if (n.kind === 'service') return n.runtime === 'docker' ? 7 : 6
  if (n.kind === 'cron') return 5
  if (n.kind === 'model') return 7
  if (n.kind === 'mcp') return 6
  if (n.kind === 'data') return 5
  if (n.kind === 'issue') return 3
  if (n.kind === 'domain') return 6
  if (n.kind === 'note') return 3
  if (n.kind === 'session') return 6
  return 4 + Math.min(6, (n.degree || 0) * 0.5) // memories grow with connections
}
function truncate(s, n) { s = s || ''; return s.length > n ? s.slice(0, n - 1) + '…' : s }
// isolate/focus mode membership test: is node n part of the focused host/workspace?
function inFocusGroup(n, fg) {
  if (!fg) return true
  if (n.label === fg.name && n.kind === fg.kind) return true
  if (fg.kind === 'fleet') return n.host === fg.name
  if (fg.kind === 'workspace') return n.workspace === fg.name || n.context === fg.name
  return false
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
