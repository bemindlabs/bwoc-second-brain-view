import { useEffect, useRef, useState } from 'react'

// MediaPipe tasks-vision from CDN (no npm dep). Loaded lazily when camera turns on.
const VIS = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14'
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'

// MediaPipe hand skeleton bone connections (21 landmarks)
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4],           // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],           // index
  [5, 9], [9, 10], [10, 11], [11, 12],      // middle
  [9, 13], [13, 14], [14, 15], [15, 16],    // ring
  [13, 17], [17, 18], [18, 19], [19, 20],   // pinky
  [0, 17],                                   // palm base
]
const TIPS = new Set([4, 8, 12, 16, 20])
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

function openness(lm) {
  let n = 0
  for (const [tip, pip] of [[8, 6], [12, 10], [16, 14], [20, 18]]) if (lm[tip].y < lm[pip].y - 0.02) n++
  if (Math.abs(lm[4].x - lm[17].x) > 0.14) n++
  return n
}

// Camera hand-gesture controller with live skeleton overlay + on-graph pointer.
//   ✋ open hand move → rotate · ✊ fist up/down → zoom · 👆 pinch → click at pointer
export default function CameraControl({ enabled, api }) {
  const videoRef = useRef(null)
  const overlayRef = useRef(null)
  const [status, setStatus] = useState('')
  const [gesture, setGesture] = useState('—')
  const [err, setErr] = useState('')
  const [pointer, setPointer] = useState(null) // {x,y,pinch} in screen px

  useEffect(() => {
    if (!enabled) return
    let stopped = false, raf = 0, stream = null, landmarker = null
    let prev = null, lastPinch = 0, pinchDown = false

    const run = async () => {
      try {
        setStatus('กำลังเปิดกล้อง…'); setErr('')
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 } })
        const video = videoRef.current
        video.srcObject = stream
        await video.play()

        setStatus('กำลังโหลดโมเดลมือ…')
        const vision = await import(/* @vite-ignore */ `${VIS}/vision_bundle.mjs`)
        const fileset = await vision.FilesetResolver.forVisionTasks(`${VIS}/wasm`)
        landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL, delegate: 'GPU' },
          numHands: 1, runningMode: 'VIDEO',
        })
        setStatus('พร้อม — ยกมือขึ้นหน้ากล้อง ✋')

        const loop = () => {
          if (stopped) return
          const v = videoRef.current
          const ov = overlayRef.current
          const octx = ov && ov.getContext('2d')
          if (octx) octx.clearRect(0, 0, ov.width, ov.height)
          if (v && v.readyState >= 2 && landmarker) {
            let res
            try { res = landmarker.detectForVideo(v, performance.now()) } catch { res = null }
            const lm = res && res.landmarks && res.landmarks[0]
            if (lm) {
              // ---- draw skeleton on the (mirrored) preview overlay ----
              if (octx) {
                octx.strokeStyle = 'rgba(125,211,252,0.85)'; octx.lineWidth = 2
                for (const [a, b] of BONES) {
                  octx.beginPath()
                  octx.moveTo(lm[a].x * ov.width, lm[a].y * ov.height)
                  octx.lineTo(lm[b].x * ov.width, lm[b].y * ov.height)
                  octx.stroke()
                }
                for (let i = 0; i < lm.length; i++) {
                  octx.fillStyle = TIPS.has(i) ? '#4ade80' : '#e8eefc'
                  octx.beginPath()
                  octx.arc(lm[i].x * ov.width, lm[i].y * ov.height, TIPS.has(i) ? 4 : 2.4, 0, 6.283)
                  octx.fill()
                }
              }

              const palm = lm[9]
              const pinch = dist(lm[4], lm[8]) < 0.06
              const open = openness(lm)
              const sz = api.current ? api.current.size() : { w: window.innerWidth, h: window.innerHeight }
              const cur = { x: (1 - palm.x), y: palm.y } // mirror x (front camera)

              // ---- on-graph pointer follows the index fingertip ----
              const tip = lm[8]
              const px = (1 - tip.x) * sz.w, py = tip.y * sz.h
              setPointer({ x: px, y: py, pinch })
              api.current && api.current.hoverAt(px, py) // node under the pointer blinks

              if (pinch) {
                setGesture('👆 pinch (คลิก)')
                if (!pinchDown && performance.now() - lastPinch > 400) {
                  pinchDown = true; lastPinch = performance.now()
                  api.current && api.current.tapAt(px, py)
                }
              } else {
                pinchDown = false
                if (prev) {
                  const dx = cur.x - prev.x, dy = cur.y - prev.y
                  if (open >= 3) {
                    setGesture('✋ หมุน')
                    api.current && api.current.rotate(dx * 6.5, dy * 5.0)
                  } else if (open <= 1) {
                    setGesture('✊ ซูม')
                    const f = 1 + (-dy) * 3.2
                    if (Math.abs(dy) > 0.004 && api.current) api.current.zoom(Math.max(0.7, Math.min(1.4, f)))
                  } else setGesture('🖐 …')
                }
              }
              prev = cur
            } else { setGesture('— ไม่พบมือ'); prev = null; setPointer(null); api.current && api.current.hoverAt(-9999, -9999) }
          }
          raf = requestAnimationFrame(loop)
        }
        loop()
      } catch (e) {
        setErr(String((e && e.message) || e)); setStatus('')
      }
    }
    run()

    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      if (landmarker && landmarker.close) try { landmarker.close() } catch { /* noop */ }
      if (stream) for (const t of stream.getTracks()) t.stop()
      setPointer(null)
    }
  }, [enabled, api])

  if (!enabled) return null
  return (
    <>
      {pointer && (
        <div className={'cam-pointer' + (pointer.pinch ? ' pinch' : '')}
          style={{ left: pointer.x, top: pointer.y }} />
      )}
      <div className="cam">
        <div className="cam-stage">
          <video ref={videoRef} muted playsInline className="cam-video" />
          <canvas ref={overlayRef} width={176} height={132} className="cam-overlay" />
        </div>
        <div className="cam-hud">
          {err ? <span className="cam-err">📷 {err}</span>
            : <><b>{gesture}</b>{status && <span className="cam-status"> · {status}</span>}</>}
        </div>
      </div>
    </>
  )
}
