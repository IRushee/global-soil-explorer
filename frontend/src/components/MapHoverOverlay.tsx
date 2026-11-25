import React, { useEffect, useRef, useState } from 'react'
import { useGlobalStore } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { Coordinate } from '../types'

function computeScaleString(): string {
  const currentZoom = scientificRenderingEngine.getZoom()
  const currentCenter = scientificRenderingEngine.getCenter()
  if (currentZoom === null || !currentCenter) {
    return 'Scale: 1 : --'
  }
  const lat = currentCenter[1]
  const resolution = 156543.03392 * Math.cos((lat * Math.PI) / 180) / Math.pow(2, currentZoom)
  const scaleValue = Math.round(resolution / 0.000264583)
  return `Scale: 1 : ${scaleValue.toLocaleString()}`
}

interface MapHoverOverlayProps {
  mapReadyGen: number
}

/**
 * Isolated map status bar and floating hover tooltip.
 * Uses requestAnimationFrame throttling so mousemove/pan/zoom never re-renders AppShell.
 */
export const MapHoverOverlay: React.FC<MapHoverOverlayProps> = React.memo(({ mapReadyGen }) => {
  const projection = useGlobalStore((s) => s.activeStudyArea.projection)

  const [hoverCoord, setHoverCoord] = useState<Coordinate | null>(null)
  const [scaleString, setScaleString] = useState('Scale: 1 : --')
  const [hoverProperties, setHoverProperties] = useState<string | null>(null)
  const [hoverSmuId, setHoverSmuId] = useState<number | null>(null)
  const [mousePos, setMousePos] = useState<{ x: number; y: number }>({ x: 0, y: 0 })

  const mouseRafRef = useRef<number | null>(null)
  const scaleRafRef = useRef<number | null>(null)
  const latestMouseEventRef = useRef<any>(null)

  useEffect(() => {
    if (mapReadyGen === 0) return

    setScaleString(computeScaleString())

    const scheduleScaleUpdate = () => {
      if (scaleRafRef.current !== null) return
      scaleRafRef.current = requestAnimationFrame(() => {
        scaleRafRef.current = null
        const nextScale = computeScaleString()
        setScaleString((prev) => (prev === nextScale ? prev : nextScale))
      })
    }

    const processMouseMove = () => {
      mouseRafRef.current = null
      const e = latestMouseEventRef.current
      if (!e) return

      setHoverCoord(e.coordinate)
      const point = e.point || e.originalEvent?.point
      if (point) {
        setMousePos({ x: point.x, y: point.y })
      }

      const overlays = useGlobalStore.getState().overlays
      const activeLayer = overlays.find((l) => l.visible)
      if (activeLayer && point) {
        const features = scientificRenderingEngine.queryRenderedFeatures(point, [activeLayer.id])
        if (features && features.length > 0) {
          const props = features[0].properties || {}
          const smuId = props.smu_id ?? null
          setHoverSmuId((prev) => (prev === smuId ? prev : smuId))

          const propName = activeLayer.styleRule?.property || 'value'
          const val = props[propName]
          let label: string | null = null
          if (val !== undefined && val !== null) {
            if (activeLayer.id === 'hwsd_texture') {
              const labels = ['Sandy', 'Loamy', 'Clayey']
              label = `Texture: ${labels[val - 1] || 'Unknown'}`
            } else if (activeLayer.id === 'hwsd_drainage') {
              const labels = ['Poorly', 'Moderately', 'Well']
              label = `Drainage: ${labels[val - 1] || 'Unknown'}`
            } else if (activeLayer.id === 'hwsd_wrb') {
              const labels = ['Luvisol', 'Cambisol', 'Fluvisol']
              label = `WRB Group: ${labels[val - 1] || 'Unknown'}`
            } else {
              label = `${activeLayer.title.replace('Soil ', '')}: ${val} ${activeLayer.units || ''}`
            }
          }
          setHoverProperties((prev) => (prev === label ? prev : label))
        } else {
          setHoverProperties((prev) => (prev === null ? prev : null))
          setHoverSmuId((prev) => (prev === null ? prev : null))
        }
      } else {
        setHoverProperties((prev) => (prev === null ? prev : null))
        setHoverSmuId((prev) => (prev === null ? prev : null))
      }
    }

    scientificRenderingEngine.on('move', scheduleScaleUpdate)
    scientificRenderingEngine.on('zoom', scheduleScaleUpdate)
    scientificRenderingEngine.on('moveend', scheduleScaleUpdate)
    scientificRenderingEngine.on('zoomend', scheduleScaleUpdate)

    scientificRenderingEngine.on('mousemove', (e) => {
      latestMouseEventRef.current = e
      if (mouseRafRef.current === null) {
        mouseRafRef.current = requestAnimationFrame(processMouseMove)
      }
    })

    scientificRenderingEngine.on('mouseout', () => {
      if (mouseRafRef.current !== null) {
        cancelAnimationFrame(mouseRafRef.current)
        mouseRafRef.current = null
      }
      latestMouseEventRef.current = null
      setHoverCoord(null)
      setHoverProperties(null)
      setHoverSmuId(null)
    })

    return () => {
      if (mouseRafRef.current !== null) {
        cancelAnimationFrame(mouseRafRef.current)
        mouseRafRef.current = null
      }
      if (scaleRafRef.current !== null) {
        cancelAnimationFrame(scaleRafRef.current)
        scaleRafRef.current = null
      }
    }
  }, [mapReadyGen])

  return (
    <>
      {/* Region 6: Unobtrusive single-line dynamic status bar in bottom-left corner */}
      <div className="absolute bottom-4 left-4 z-20 flex items-center gap-2 px-2.5 py-1 bg-theme-panel backdrop-blur-md border border-theme-border rounded-lg shadow-premium pointer-events-auto select-none text-[10px] font-mono text-theme-text-sec">
        <span className="truncate max-w-[200px]">
          {hoverCoord
            ? `Cursor: ${hoverCoord.longitude.toFixed(6)}°E, ${hoverCoord.latitude.toFixed(6)}°N`
            : 'Cursor: --, --'}
        </span>
        <span className="text-theme-border">|</span>
        <span>{scaleString}</span>
        <span className="text-theme-border">|</span>
        <span>{projection}</span>
        {hoverProperties && (
          <>
            <span className="text-theme-border">|</span>
            <span className="text-teal-500 font-semibold">{hoverProperties}</span>
          </>
        )}
      </div>

      {/* Floating Map Tooltip */}
      {hoverCoord && hoverProperties && (
        <div
          style={{
            position: 'absolute',
            left: mousePos.x + 16,
            top: mousePos.y + 16,
            pointerEvents: 'none',
            zIndex: 40,
          }}
          className="px-2.5 py-1.5 bg-theme-panel/95 backdrop-blur-md border border-theme-border/80 rounded-xl shadow-premium text-[11px] font-sans text-theme-text flex flex-col gap-0.5 select-none"
        >
          <div className="font-extrabold text-[9px] text-teal-400 uppercase tracking-wider">Soil Property</div>
          <div className="font-bold text-theme-text-sec">{hoverProperties}</div>
          <div className="text-[9px] text-theme-text-muted">SMU ID: {hoverSmuId}</div>
        </div>
      )}
    </>
  )
})
MapHoverOverlay.displayName = 'MapHoverOverlay'
