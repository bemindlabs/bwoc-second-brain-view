import { useEffect, useMemo, useRef, useState } from 'react'
import NeuralGraph from './NeuralGraph.jsx'
import CameraControl from './CameraControl.jsx'
import { GROUPS, groupColor } from './theme.js'
import graph from './data/graph.json'

// bulk detail groups that start hidden; single source of truth for both the
// initial `hidden` state and the deep-link hash default (canonical order)
const DEFAULT_HIDDEN = ['commit', 'note', 'issue']

export default function App() {
  const [selected, setSelected] = useState(null)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [copied, setCopied] = useState(false)
  // bulk detail groups start hidden so the ~700-node brain loads clean & fast;
  // click them in the legend to reveal.
  const [hidden, setHidden] = useState(() => new Set(DEFAULT_HIDDEN))
  // legend SOLO: when set, only this one group is shown on the canvas
  const [soloGroup, setSoloGroup] = useState(null)
  // per-group expand state for the detail-panel connections list
  const [expandedConn, setExpandedConn] = useState(() => new Set())
  // top-hubs panel open/collapsed
  const [hubsOpen, setHubsOpen] = useState(true)
  // isolate/focus mode: null, or { kind:'fleet'|'workspace', name } — the anchor's label
  const [focusGroup, setFocusGroup] = useState(null)
  // path-tracing: the start neuron (full node object) for the shortest-path trace
  const [pathAnchor, setPathAnchor] = useState(null)
  // hop-depth neighborhood explorer: how many BFS rings of the selected node to emphasize (1/2/3)
  const [hopDepth, setHopDepth] = useState(1)
  // help / shortcuts overlay (opened via `?` or the topbar button)
  const [helpOpen, setHelpOpen] = useState(false)
  // 3D sphere mode: nodes on a rotating globe (auto-spin + drag to rotate)
  const [sphere, setSphere] = useState(false)
  // brain shape: deform the 3D layout into an anatomical brain (implies sphere/3D)
  const [brain, setBrain] = useState(false)
  // auto-spin in 3D mode (drag still rotates when paused)
  const [autoRotate, setAutoRotate] = useState(true)
  // webcam hand-gesture control (rotate / zoom / click)
  const [camera, setCamera] = useState(false)
  const graphApiRef = useRef(null)
  const helpRef = useRef(null)

  const byId = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [])
  const neighbors = useMemo(() => {
    const m = new Map(graph.nodes.map(n => [n.id, []]))
    for (const l of graph.links) {
      m.get(l.source)?.push({ id: l.target, kind: l.kind })
      m.get(l.target)?.push({ id: l.source, kind: l.kind })
    }
    return m
  }, [])

  // most-connected neurons (degree from the neighbors map) — the graph's hubs
  const hubs = useMemo(() => {
    return graph.nodes
      .map(n => ({ node: n, deg: (neighbors.get(n.id) || []).length }))
      .sort((a, b) => b.deg - a.deg)
      .slice(0, 8)
  }, [neighbors])

  // 1-based connectivity rank per node id (most-connected = 1), for the detail panel
  const degreeRank = useMemo(() => {
    const ranked = graph.nodes
      .map(n => ({ id: n.id, deg: (neighbors.get(n.id) || []).length }))
      .sort((a, b) => b.deg - a.deg)
    const m = new Map()
    ranked.forEach((r, i) => m.set(r.id, i + 1))
    return m
  }, [neighbors])

  // search results for the go-to dropdown — scored & ranked (best match first,
  // hubs win ties), each row carries its degree so the UI can badge it
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const wordRe = new RegExp('\\b' + esc)
    const scored = []
    for (const n of graph.nodes) {
      const label = (n.label || '').toLowerCase()
      const desc = (n.description || '').toLowerCase()
      let score = 0
      if (label === q) score = 100
      else if (label.startsWith(q)) score = 80
      else if (label.includes(q)) score = 60
      else if (wordRe.test(desc)) score = 40
      else if (desc.includes(q)) score = 20
      if (score > 0) scored.push({ node: n, score, deg: (neighbors.get(n.id) || []).length })
    }
    return scored
      .sort((a, b) => b.score - a.score || b.deg - a.deg)
      .slice(0, 12)
  }, [query, neighbors])

  // reset the keyboard highlight whenever the query changes so a stale index
  // never points past the new list
  useEffect(() => { setActiveIndex(0) }, [query])

  // groups present in the graph, in legend order
  const legendGroups = useMemo(() => {
    const counts = graph.stats.byGroup || {}
    return Object.keys(GROUPS).filter(g => counts[g]).map(g => ({ g, n: counts[g], ...GROUPS[g] }))
  }, [])

  const toggleGroup = (g) => setHidden(prev => {
    const next = new Set(prev)
    next.has(g) ? next.delete(g) : next.add(g)
    return next
  })

  // solo toggle for a legend group — clicking the soloed group again clears it
  const toggleSolo = (g) => setSoloGroup(prev => (prev === g ? null : g))

  // the hidden-set the canvas actually renders/hit-tests against: in solo mode
  // every legend group except the soloed one is hidden; otherwise plain `hidden`
  const effectiveHidden = useMemo(() => {
    if (!soloGroup) return hidden
    return new Set(legendGroups.map(l => l.g).filter(g => g !== soloGroup))
  }, [soloGroup, hidden, legendGroups])

  const sel = selected ? byId.get(selected.id) : null
  const selConns = sel ? (neighbors.get(sel.id) || []) : []

  // shortest link-path between the path anchor and the current selection (BFS,
  // unweighted, over the existing neighbors adjacency). Returns null when there
  // is nothing to trace, { disconnected:true } when no path exists, else { ids }.
  const pathTrace = useMemo(() => {
    if (!pathAnchor || !sel || pathAnchor.id === sel.id) return null
    const start = pathAnchor.id, goal = sel.id
    const prev = new Map([[start, null]])
    const queue = [start]
    let found = false
    while (queue.length) {
      const cur = queue.shift()
      if (cur === goal) { found = true; break }
      for (const { id } of (neighbors.get(cur) || [])) {
        if (!prev.has(id)) { prev.set(id, cur); queue.push(id) }
      }
    }
    if (!found) return { disconnected: true }
    const ids = []
    for (let at = goal; at != null; at = prev.get(at)) ids.push(at)
    ids.reverse()
    return { ids }
  }, [pathAnchor, sel, neighbors])

  // canvas-facing sets: node ids on the path, and canonical `a|b` edge keys for
  // each consecutive hop. null when no valid path is active.
  const { pathNodeSet, pathEdgeSet } = useMemo(() => {
    if (!pathTrace || !pathTrace.ids) return { pathNodeSet: null, pathEdgeSet: null }
    const ids = pathTrace.ids
    const nodeSet = new Set(ids)
    const edgeSet = new Set()
    for (let i = 0; i + 1 < ids.length; i++) {
      edgeSet.add([ids[i], ids[i + 1]].sort().join('|'))
    }
    return { pathNodeSet: nodeSet, pathEdgeSet: edgeSet }
  }, [pathTrace])

  // the selected node's highest-degree neighbor (for the one-click hub hop)
  const topNeighbor = useMemo(() => {
    let best = null, bestDeg = -1
    for (const { id } of selConns) {
      const nn = byId.get(id)
      if (!nn) continue
      const d = (neighbors.get(id) || []).length
      if (d > bestDeg) { bestDeg = d; best = nn }
    }
    return best
  }, [selConns, neighbors])

  // bucket the selected node's neighbors by group, ordered by GROUPS key order
  const connSections = useMemo(() => {
    const deg = (id) => (neighbors.get(id) || []).length
    const buckets = new Map()
    for (const { id } of selConns) {
      const nn = byId.get(id)
      if (!nn) continue
      if (!buckets.has(nn.group)) buckets.set(nn.group, [])
      buckets.get(nn.group).push(nn)
    }
    return Object.keys(GROUPS)
      .filter(g => buckets.has(g))
      .map(g => ({
        g,
        label: (GROUPS[g] || {}).label || g,
        color: groupColor(g),
        nodes: buckets.get(g).sort((a, b) => deg(b.id) - deg(a.id) || (a.label || '').localeCompare(b.label || '')),
      }))
  }, [selConns, neighbors])

  const genDate = new Date(graph.generatedAt)

  // echo-suppression guards for the view-state <-> URL round-trip
  const lastAppliedHashRef = useRef(null)
  const restoringRef = useRef(false)
  const prevSelIdRef = useRef(null)

  // parse the URL hash into a plain map keyed by n,f,h,s,g. A legacy bare
  // `#n=<id>` (no `&`) parses to `{ n: '<id>' }`; empty hash → {}.
  const parseHash = () => {
    const raw = location.hash.slice(1)
    if (!raw) return {}
    const out = {}
    for (const seg of raw.split('&')) {
      const eq = seg.indexOf('=')
      if (eq < 0) continue
      const k = seg.slice(0, eq)
      try {
        out[k] = decodeURIComponent(seg.slice(eq + 1))
      } catch {
        /* malformed segment — skip it, keep the rest */
      }
    }
    return out
  }

  // restore the full analytical view from a parsed hash map
  const applyHash = (map) => {
    setSelected(map.n ? (byId.get(map.n) || null) : null)
    if (map.f) {
      const [kind, ...rest] = map.f.split(':')
      setFocusGroup((kind === 'fleet' || kind === 'workspace') ? { kind, name: rest.join(':') } : null)
    } else {
      setFocusGroup(null)
    }
    setSoloGroup(map.s || null)
    const h = Number(map.h)
    setHopDepth([1, 2, 3].includes(h) ? h : 1)
    setHidden(map.g != null ? new Set(map.g.split(',').filter(Boolean)) : new Set(DEFAULT_HIDDEN))
  }

  // assemble ONLY non-default keys, in a fixed order, into a stable URL hash
  const buildHash = () => {
    const parts = []
    if (selected) parts.push('n=' + encodeURIComponent(selected.id))
    if (focusGroup) parts.push('f=' + focusGroup.kind + ':' + encodeURIComponent(focusGroup.name))
    if (selected && hopDepth !== 1) parts.push('h=' + hopDepth)
    if (soloGroup) parts.push('s=' + encodeURIComponent(soloGroup))
    const cur = [...hidden].sort().join(',')
    const def = [...DEFAULT_HIDDEN].sort().join(',')
    if (cur !== def) parts.push('g=' + [...hidden].map(encodeURIComponent).join(','))
    return parts.length ? '#' + parts.join('&') : location.pathname + location.search
  }

  // mount-time deep-link: restore the full view from the URL hash (once)
  useEffect(() => {
    restoringRef.current = true
    applyHash(parseHash())
    lastAppliedHashRef.current = location.hash
    prevSelIdRef.current = parseHash().n || null
    restoringRef.current = false
  }, [])

  // global keys: `?` toggles the help overlay (but not while typing in the search
  // box), Escape closes help FIRST (else it would also nuke focus/path/solo), and
  // otherwise Escape exits focus/path/solo mode
  useEffect(() => {
    const onKey = e => {
      if (e.key === '?' && e.target.tagName !== 'INPUT') {
        e.preventDefault(); setHelpOpen(o => !o); return
      }
      if ((e.key === 'g' || e.key === 'G') && e.target.tagName !== 'INPUT') {
        e.preventDefault(); setSphere(s => !s); return
      }
      if (e.key === 'Escape') {
        if (helpOpen) { setHelpOpen(false); return }
        setFocusGroup(null); setPathAnchor(null); setSoloGroup(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [helpOpen])

  // move focus into the help panel when it opens (for the focus-trap + a11y)
  useEffect(() => {
    if (helpOpen) helpRef.current?.focus()
  }, [helpOpen])

  // trap Tab within the open help panel: wrap focus at the ends
  const onHelpKeyDown = e => {
    if (e.key !== 'Tab' || !helpRef.current) return
    const focusable = helpRef.current.querySelectorAll(
      'button, [href], input, [tabindex]:not([tabindex="-1"])'
    )
    if (!focusable.length) return
    const first = focusable[0], last = focusable[focusable.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault(); last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus()
    }
  }

  // a command from inside the help overlay: run it, then close the overlay
  const helpDo = fn => () => { fn(); setHelpOpen(false) }

  // browser back/forward moves between full saved views
  useEffect(() => {
    const onHash = () => {
      restoringRef.current = true
      applyHash(parseHash())
      lastAppliedHashRef.current = location.hash
      // seed prevSelIdRef to the restored node (mirrors the mount effect) so the
      // async [selected] reset effect does not treat this restore as a new-node
      // selection and clobber the restored hop-depth on browser back/forward.
      prevSelIdRef.current = parseHash().n || null
      restoringRef.current = false
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // new-selection side effects: reset per-node UI ONLY when the selection id
  // genuinely changes to a new node and we are not restoring a saved view
  useEffect(() => {
    if (!restoringRef.current && (selected?.id ?? null) !== prevSelIdRef.current) {
      setCopied(false)
      setExpandedConn(new Set())
      setHopDepth(1)
    }
    prevSelIdRef.current = selected?.id ?? null
  }, [selected])

  // keep the URL hash in sync with the whole analytical view
  useEffect(() => {
    if (restoringRef.current) return
    const want = buildHash()
    const clear = location.pathname + location.search
    if (want !== location.hash && want !== clear) {
      history.replaceState(null, '', want)
      lastAppliedHashRef.current = location.hash
    } else if (want === clear && location.hash) {
      history.replaceState(null, '', clear)
      lastAppliedHashRef.current = location.hash
    }
  }, [selected, focusGroup, soloGroup, hopDepth, hidden])

  const handleCopy = () => {
    try {
      Promise.resolve(navigator.clipboard?.writeText(location.href)).catch(() => {})
    } catch {
      /* non-secure context — ignore */
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className="app">
      <NeuralGraph
        graph={graph}
        selected={sel}
        onSelect={setSelected}
        hidden={effectiveHidden}
        query={query}
        focusGroup={focusGroup}
        onFocusGroup={setFocusGroup}
        pathNodeSet={pathNodeSet}
        pathEdgeSet={pathEdgeSet}
        hopDepth={hopDepth}
        sphere={sphere || brain}
        brain={brain}
        autoRotate={autoRotate}
        apiRef={graphApiRef}
      />
      <CameraControl enabled={camera} api={graphApiRef} />

      <div className="topbar">
        <div className="brand">🧠 Second Brain
          <small>ทุกงานทุก fleet ของที่รัก</small>
        </div>
        <div className="search-wrap">
          <input
            className="search"
            placeholder="ค้นหา neuron…"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'ArrowDown' && results.length) {
                e.preventDefault()
                setActiveIndex(i => Math.min(i + 1, results.length - 1))
              } else if (e.key === 'ArrowUp' && results.length) {
                e.preventDefault()
                setActiveIndex(i => Math.max(i - 1, 0))
              } else if (e.key === 'Enter') {
                if (results[activeIndex]) setSelected(results[activeIndex].node)
              } else if (e.key === 'Escape') { setQuery(''); setFocusGroup(null); setPathAnchor(null); setSoloGroup(null) }
            }}
          />
          {results.length > 0 && (
            <div className="results">
              {results.map((r, i) => (
                <div
                  key={r.node.id}
                  className={'results-row' + (i === activeIndex ? ' active' : '')}
                  onMouseEnter={() => setActiveIndex(i)}
                  onClick={() => setSelected(r.node)}
                >
                  <span className="dot" style={{ color: groupColor(r.node.group), background: groupColor(r.node.group) }} />
                  <span>{r.node.label}</span>
                  <span className="group">{(GROUPS[r.node.group] || {}).label || r.node.group}</span>
                  <span className="deg">{r.deg}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <button
          className={'help-btn' + (sphere ? ' active' : '')}
          aria-label="โหมดทรงกลม 3D"
          aria-pressed={sphere}
          title="โหมดทรงกลมหมุน 3D (g)"
          onClick={() => setSphere(s => !s)}
        >🌐</button>
        <button
          className={'help-btn' + (brain ? ' active' : '')}
          aria-label="รูปทรงสมอง 3D"
          aria-pressed={brain}
          title="รูปทรงสมองหมุน 3D"
          onClick={() => setBrain(b => !b)}
        >🧠</button>
        {(sphere || brain) && (
          <button
            className="help-btn"
            aria-label={autoRotate ? 'หยุดหมุนอัตโนมัติ' : 'เล่นการหมุน'}
            aria-pressed={!autoRotate}
            title={autoRotate ? 'หยุดหมุนอัตโนมัติ' : 'เล่นการหมุนอัตโนมัติ'}
            onClick={() => setAutoRotate(r => !r)}
          >{autoRotate ? '⏸' : '▶'}</button>
        )}
        <button
          className={'help-btn' + (camera ? ' active' : '')}
          aria-label="ควบคุมด้วยกล้อง (ท่ามือ)"
          aria-pressed={camera}
          title="คุมด้วยกล้อง: โบกมือหมุน · กำมือซูม · จีบนิ้วคลิก"
          onClick={() => setCamera(c => { const next = !c; if (next) setSphere(true); return next })}
        >📷</button>
        <button
          className="help-btn"
          aria-label="ช่วยเหลือ / คีย์ลัด"
          title="ช่วยเหลือ (?)"
          onClick={() => setHelpOpen(true)}
        >?</button>
        <div className="stats">
          <b>{graph.stats.nodes}</b> neurons · <b>{graph.stats.links}</b> synapses<br />
          {graph.stats.sources.memories} memories · {graph.stats.sources.workspaces} workspaces ·{' '}
          {graph.stats.sources.agents} agents · {graph.stats.sources.fleet} fleet ·{' '}
          {graph.stats.sources.repos} repos · {graph.stats.sources.commits} commits ·{' '}
          {graph.stats.sources.services} services · {graph.stats.sources.crons} cron ·{' '}
          {graph.stats.sources.notes} notes · {graph.stats.sources.models} models
          {graph.stats.sources.domains != null && <> · {graph.stats.sources.domains} domains</>}
          {graph.stats.sources.mcp != null && <> · {graph.stats.sources.mcp} MCP</>}
          {graph.stats.sources.hosts != null && <> · <b>{graph.stats.sources.hosts}</b> hosts</>}
        </div>
      </div>

      <div className="legend">
        {legendGroups.map(({ g, n, color, label }) => (
          <div
            key={g}
            className={'legend-row' + (hidden.has(g) ? ' off' : '') + (soloGroup === g ? ' solo' : '')}
            onClick={() => toggleGroup(g)}
            title="คลิกเพื่อซ่อน/แสดง"
          >
            <span className="dot" style={{ color, background: color }} />
            <span>{label}</span>
            <b>{n}</b>
            <button
              className="solo-btn"
              onClick={e => { e.stopPropagation(); toggleSolo(g) }}
              title={soloGroup === g ? 'เลิกโฟกัสกลุ่มนี้' : 'โฟกัสเฉพาะกลุ่มนี้'}
            >
              {soloGroup === g ? '◉' : '◎'}
            </button>
          </div>
        ))}
        {soloGroup && (
          <button className="legend-showall" onClick={() => setSoloGroup(null)}>
            แสดงทุกกลุ่ม
          </button>
        )}
      </div>

      <div className={'hubs' + (hubsOpen ? '' : ' collapsed')}>
        <div className="hubs-head" onClick={() => setHubsOpen(o => !o)} title="คลิกเพื่อย่อ/ขยาย">
          <span>Top Hubs</span>
          <b>{hubsOpen ? '−' : '+'}</b>
        </div>
        {hubsOpen && (
          <div className="hubs-list">
            {hubs.map(({ node, deg }) => (
              <div key={node.id} className="hubs-row" onClick={() => setSelected(node)} title="คลิกเพื่อบินไปหา">
                <span className="dot" style={{ color: groupColor(node.group), background: groupColor(node.group) }} />
                <span className="hubs-label">{node.label}</span>
                <b>{deg}</b>
              </div>
            ))}
          </div>
        )}
      </div>

      {sel && (
        <div className="detail">
          <button className="close" onClick={() => setSelected(null)}>×</button>
          <h3>{sel.label}</h3>
          <span className="tag" style={{ color: groupColor(sel.group) }}>
            {(GROUPS[sel.group] || {}).label || sel.group}
          </span>
          {sel.ip && <span className="tag" style={{ color: '#8a97b0' }}>{sel.ip}</span>}
          {sel.sha && <span className="tag" style={{ color: groupColor('commit') }}>#{sel.sha}</span>}
          {sel.workspace && <span className="tag" style={{ color: groupColor('workspace') }}>{sel.workspace}</span>}
          {sel.context && sel.context !== 'root' && <span className="tag" style={{ color: groupColor('workspace') }}>{sel.context}</span>}
          {sel.commits != null && <span className="tag" style={{ color: groupColor('repo') }}>{sel.commits} commits</span>}
          {sel.host && <span className="tag" style={{ color: groupColor('fleet') }}>{sel.host}</span>}
          {sel.runtime && <span className="tag" style={{ color: groupColor('service') }}>{sel.runtime}</span>}
          {sel.schedule && <span className="tag" style={{ color: groupColor('cron') }}>{sel.schedule}</span>}
          <div>
            <button className="copylink" onClick={handleCopy}>{copied ? 'คัดลอกแล้ว ✓' : 'คัดลอกลิงก์'}</button>
            {(!pathAnchor || pathAnchor.id === sel.id) && (
              <button className="copylink" onClick={() => setPathAnchor(sel)}>🔗 ตั้งต้นเส้นทาง</button>
            )}
          </div>
          {pathAnchor && (
            <div className="pathbox">
              {pathAnchor.id === sel.id ? (
                <span className="pathhint">เลือก neuron ปลายทาง…</span>
              ) : pathTrace && pathTrace.disconnected ? (
                <span className="pathhint">ไม่มีเส้นทางเชื่อม</span>
              ) : pathTrace && pathTrace.ids ? (
                <span className="pathcrumb">
                  {pathTrace.ids.map((id, i) => {
                    const node = byId.get(id)
                    if (!node) return null
                    return (
                      <span key={id}>
                        {i > 0 && <span className="pathsep">›</span>}
                        <span className="chip" onClick={() => setSelected(node)}>
                          <span className="dot" style={{ color: groupColor(node.group), background: groupColor(node.group) }} />
                          {node.label}
                        </span>
                      </span>
                    )
                  })}
                </span>
              ) : null}
              <button className="clear" onClick={() => setPathAnchor(null)}>✕ ล้างเส้นทาง</button>
            </div>
          )}
          <div className="rank">
            <span>อันดับ <b>{degreeRank.get(sel.id) || '—'}</b>/{graph.nodes.length}</span>
            <span><b>{selConns.length}</b> เชื่อมโยง</span>
            {topNeighbor && (
              <span>ฮับใกล้สุด · <a onClick={() => setSelected(topNeighbor)}>{topNeighbor.label}</a></span>
            )}
          </div>
          {sel.description && <p>{sel.description}</p>}
          {sel.text && (sel.kind === 'memory' || sel.kind === 'commit') && (
            <p style={{ opacity: 0.85, whiteSpace: 'pre-wrap' }}>
              {sel.text.trim().slice(0, 260)}{sel.kind === 'memory' ? '…' : ''}
            </p>
          )}
          <div className="conn">
            <div className="conn-title">เชื่อมโยง · {selConns.length}</div>
            {connSections.map(({ g, label, color, nodes }) => {
              const isOpen = expandedConn.has(g)
              const shown = isOpen ? nodes : nodes.slice(0, 12)
              return (
                <div key={g} className="conn-section">
                  <div className="conn-section-head">
                    <span className="dot" style={{ color, background: color }} />
                    <span>{label} · {nodes.length}</span>
                  </div>
                  {shown.map(nn => (
                    <span key={nn.id} className="chip" onClick={() => setSelected(nn)}>
                      <span className="dot" style={{ color: groupColor(nn.group), background: groupColor(nn.group) }} />
                      {nn.label}
                      <span className="cdeg">{(neighbors.get(nn.id) || []).length}</span>
                    </span>
                  ))}
                  {nodes.length > 12 && !isOpen && (
                    <button
                      className="conn-more"
                      onClick={() => setExpandedConn(prev => {
                        const next = new Set(prev)
                        next.add(g)
                        return next
                      })}
                    >
                      +{nodes.length - 12} เพิ่มเติม
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {sel && (
        <div className="hopctl" title="ระยะการเชื่อมโยงที่เน้น (hop)">
          <span className="hoplabel">ระยะ</span>
          {[1, 2, 3].map(d => (
            <button
              key={d}
              className={'hopbtn' + (hopDepth === d ? ' active' : '')}
              onClick={() => setHopDepth(d)}
            >
              {d}
            </button>
          ))}
        </div>
      )}

      {focusGroup && (
        <button className="focus-badge" onClick={() => setFocusGroup(null)} title="ออกจากโฟกัส (Esc)">
          🔒 โฟกัส: {focusGroup.name} · ✕
        </button>
      )}

      <div className="hint">
        ลาก = เลื่อน · สกอร์ล = ซูม · คลิก neuron = ดูรายละเอียด<br />
        อัปเดตล่าสุด {isNaN(genDate) ? '—' : genDate.toLocaleString('th-TH')}
      </div>

      {helpOpen && (
        <div className="help-backdrop" onClick={() => setHelpOpen(false)}>
          <div
            className="help-panel"
            role="dialog"
            aria-modal="true"
            aria-label="คีย์ลัดและท่าทาง"
            ref={helpRef}
            tabIndex={-1}
            onClick={e => e.stopPropagation()}
            onKeyDown={onHelpKeyDown}
          >
            <div className="help-head">
              <h3>คีย์ลัด &amp; ท่าทาง</h3>
              <button className="help-close" aria-label="ปิด" onClick={() => setHelpOpen(false)}>×</button>
            </div>

            <div className="help-section">
              <div className="help-section-title">เลื่อน / ซูม (Navigate)</div>
              <div className="help-row"><span className="gkey">ลากที่ว่าง</span><span>เลื่อนมุมมอง (pan)</span></div>
              <div className="help-row"><span className="gkey">สกอร์ล / pinch</span><span>ซูมเข้า-ออก</span></div>
              <div className="help-row"><span className="gkey">คลิก neuron</span><span>เลือก + บินไปหา</span></div>
              <div className="help-row"><span className="gkey">ลาก neuron</span><span>ย้ายตำแหน่ง node</span></div>
              <div className="help-row"><span className="gkey">คลิกที่ว่าง</span><span>ยกเลิกการเลือก</span></div>
            </div>

            <div className="help-section">
              <div className="help-section-title">กรอง (Filter)</div>
              <div className="help-row"><span className="gkey">คลิกแถว legend</span><span>ซ่อน / แสดงกลุ่ม</span></div>
              <div className="help-row"><span className="gkey">◎ solo</span><span>โชว์เฉพาะกลุ่มเดียว</span></div>
              <div className="help-row"><span className="gkey">พิมพ์ค้นหา</span><span>↑ / ↓ เลือก · Enter ไปหา · Esc ล้าง</span></div>
              <div className="help-row">
                <span className="gkey">solo กลุ่ม</span>
                <span className="help-do-wrap">
                  {legendGroups.map(({ g, label }) => (
                    <button key={g} className="help-do" onClick={helpDo(() => setSoloGroup(g))}>{label}</button>
                  ))}
                  <button className="help-do" onClick={helpDo(() => setSoloGroup(null))}>แสดงทุกกลุ่ม</button>
                </span>
              </div>
            </div>

            <div className="help-section">
              <div className="help-section-title">สำรวจ (Explore)</div>
              <div className="help-row"><span className="gkey">Shift+คลิก / ดับเบิลคลิก</span><span>โฟกัส / แยกคลัสเตอร์ (fleet · workspace)</span></div>
              <div className="help-row">
                <span className="gkey">ระยะ 1/2/3</span>
                <span className="help-do-wrap">
                  {[1, 2, 3].map(d => (
                    <button
                      key={d}
                      className="help-do"
                      disabled={!sel}
                      title={sel ? '' : 'เลือก neuron ก่อน'}
                      onClick={helpDo(() => setHopDepth(d))}
                    >{d}</button>
                  ))}
                  <span className="help-note">วงแหวนเพื่อนบ้าน (hop) ของ node ที่เลือก</span>
                </span>
              </div>
              <div className="help-row">
                <span className="gkey">Top Hubs</span>
                <span className="help-do-wrap">
                  {hubs.slice(0, 6).map(({ node }) => (
                    <button key={node.id} className="help-do" onClick={helpDo(() => setSelected(node))}>{node.label}</button>
                  ))}
                </span>
              </div>
              <div className="help-row"><span className="gkey">ตั้งต้นเส้นทาง</span><span>เลือกอีก neuron → เส้นทางสั้นสุด (BFS)</span></div>
              <div className="help-row"><span className="gkey">connection chips</span><span>คลิกเพื่อกระโดดหาเพื่อนบ้าน · "ฮับใกล้สุด"</span></div>
            </div>

            <div className="help-section">
              <div className="help-section-title">แชร์ (Share)</div>
              <div className="help-row">
                <span className="gkey">คัดลอกลิงก์</span>
                <span className="help-do-wrap">
                  <button className="help-do" onClick={helpDo(handleCopy)}>คัดลอก deep-link</button>
                  <span className="help-note">มุมมองถูกบันทึกใน URL อัตโนมัติ</span>
                </span>
              </div>
              <div className="help-row"><span className="gkey">back / forward</span><span>สลับมุมมองที่บันทึกไว้</span></div>
            </div>

            <div className="help-section">
              <div className="help-section-title">ทั่วไป (Global)</div>
              <div className="help-row"><span className="gkey">Esc</span><span>ออกจากโฟกัส / เส้นทาง / solo (และปิดหน้านี้)</span></div>
              <div className="help-row"><span className="gkey">?</span><span>เปิด / ปิดหน้านี้</span></div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
