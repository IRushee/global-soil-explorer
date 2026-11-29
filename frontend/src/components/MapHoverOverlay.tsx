import React, { useCallback, useEffect, useRef, useState } from 'react'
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
 * Uses requestAnimationFrame throttling and direct GPU transform updates so mousemove/pan/zoom
 * never triggers layout reflow or re-renders AppShell.
 */
export const MapHoverOverlay: React.FC<MapHoverOverlayProps> = React.memo(({ mapReadyGen }) => {
  const projection = useGlobalStore((s) => s.activeStudyArea.projection)

  const [hoverCoord, setHoverCoord] = useState<Coordinate | null>(null)
  const [scaleString, setScaleString] = useState('Scale: 1 : --')
  const [hoverProperties, setHoverProperties] = useState<string | null>(null)
  const [hoverSmuId, setHoverSmuId] = useState<number | null>(null)

  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const mouseRafRef = useRef<number | null>(null)
  const scaleRafRef = useRef<number | null>(null)
  const latestMouseEventRef = useRef<any>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const tooltipPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const isPanningRef = useRef(false)
  const isZoomingRef = useRef(false)

  const setTooltipEl = useCallback((el: HTMLDivElement | null) => {
    tooltipRef.current = el
    if (el) {
      el.style.transform = `translate3d(${tooltipPosRef.current.x + 16}px, ${tooltipPosRef.current.y + 16}px, 0)`
    }
  }, [])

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

    const handleMoveStart = () => {
      isPanningRef.current = true
    }

    const handleMoveEnd = () => {
      isPanningRef.current = false
      scheduleScaleUpdate()
    }

    const handleZoomStart = () => {
      isZoomingRef.current = true
    }

    const handleZoomEnd = () => {
      isZoomingRef.current = false
      scheduleScaleUpdate()
    }

    const processMouseMove = () => {
      mouseRafRef.current = null
      const e = latestMouseEventRef.current
      if (!e) return

      if (
        isPanningRef.current ||
        isZoomingRef.current ||
        (e.originalEvent?.originalEvent?.buttons ?? 0) !== 0
      ) {
        return
      }

      const point = e.point || e.originalEvent?.point
      if (point) {
        const prevPt = lastPointerRef.current
        if (prevPt) {
          const dx = point.x - prevPt.x
          const dy = point.y - prevPt.y
          if (dx * dx + dy * dy < 4) {
            return
          }
        }
        lastPointerRef.current = { x: point.x, y: point.y }
        tooltipPosRef.current = { x: point.x, y: point.y }
        if (tooltipRef.current) {
          tooltipRef.current.style.transform = `translate3d(${point.x + 16}px, ${point.y + 16}px, 0)`
        }
      }

      if (e.coordinate) {
        setHoverCoord((prev) => {
          if (
            prev &&
            prev.latitude === e.coordinate.latitude &&
            prev.longitude === e.coordinate.longitude
          ) {
            return prev
          }
          return e.coordinate
        })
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

    const handleMouseMove = (e: any) => {
      if (
        isPanningRef.current ||
        isZoomingRef.current ||
        (e.originalEvent?.originalEvent?.buttons ?? 0) !== 0
      ) {
        return
      }
      latestMouseEventRef.current = e
      if (mouseRafRef.current === null) {
        mouseRafRef.current = requestAnimationFrame(processMouseMove)
      }
    }

    const handleMouseOut = () => {
      if (mouseRafRef.current !== null) {
        cancelAnimationFrame(mouseRafRef.current)
        mouseRafRef.current = null
      }
      latestMouseEventRef.current = null
      lastPointerRef.current = null
      setHoverCoord(null)
      setHoverProperties(null)
      setHoverSmuId(null)
    }

    scientificRenderingEngine.on('move', scheduleScaleUpdate)
    scientificRenderingEngine.on('zoom', scheduleScaleUpdate)
    scientificRenderingEngine.on('movestart', handleMoveStart)
    scientificRenderingEngine.on('zoomstart', handleZoomStart)
    scientificRenderingEngine.on('moveend', handleMoveEnd)
    scientificRenderingEngine.on('zoomend', handleZoomEnd)
    scientificRenderingEngine.on('mousemove', handleMouseMove)
    scientificRenderingEngine.on('mouseout', handleMouseOut)

    return () => {
      scientificRenderingEngine.off('move', scheduleScaleUpdate)
      scientificRenderingEngine.off('zoom', scheduleScaleUpdate)
      scientificRenderingEngine.off('movestart', handleMoveStart)
      scientificRenderingEngine.off('zoomstart', handleZoomStart)
      scientificRenderingEngine.off('moveend', handleMoveEnd)
      scientificRenderingEngine.off('zoomend', handleZoomEnd)
      scientificRenderingEngine.off('mousemove', handleMouseMove)
      scientificRenderingEngine.off('mouseout', handleMouseOut)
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
          ref={setTooltipEl}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            willChange: 'transform',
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
