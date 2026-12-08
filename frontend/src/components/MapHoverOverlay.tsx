import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useGlobalStore } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { soilApi } from '../api/client'
import { Coordinate, OverlayLayer } from '../types'
import { formatCoordinatePair } from '../utils/formatters'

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

function formatLayerHoverValue(layer: OverlayLayer, props: Record<string, any>): string | null {
  const propName = layer.styleRule?.property || 'value'
  const val = props[propName]
  if (val === undefined || val === null) return null

  const shortTitle = layer.title.replace(/^Soil\s+/i, '')
  if (layer.legend?.type === 'categorical' && layer.legend.values && layer.legend.labels) {
    const numVal = Number(val)
    const idx = layer.legend.values.indexOf(numVal)
    const decoded = idx !== -1 ? layer.legend.labels[idx] : String(val)
    return `${shortTitle}: ${decoded}`
  }

  const formattedVal =
    typeof val === 'number' && !Number.isInteger(val) ? Number(val.toFixed(2)) : val
  const unitSuffix = layer.units ? ` ${layer.units}` : ''
  return `${shortTitle}: ${formattedVal}${unitSuffix}`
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
  const mapProjection = useGlobalStore((s) => s.mapProjection)
  const coordFormat = useGlobalStore((s) => s.coordFormat)
  const mapToolMode = useGlobalStore((s) => s.mapToolMode)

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
  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dwellAbortRef = useRef<AbortController | null>(null)
  const lastPrefetchKeyRef = useRef<string | null>(null)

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

    const cancelDwellPrefetch = () => {
      if (dwellTimerRef.current !== null) {
        clearTimeout(dwellTimerRef.current)
        dwellTimerRef.current = null
      }
      if (dwellAbortRef.current) {
        dwellAbortRef.current.abort()
        dwellAbortRef.current = null
      }
    }

    const handleMoveStart = () => {
      isPanningRef.current = true
      cancelDwellPrefetch()
    }

    const handleMoveEnd = () => {
      isPanningRef.current = false
      scheduleScaleUpdate()
    }

    const handleZoomStart = () => {
      isZoomingRef.current = true
      cancelDwellPrefetch()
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

      const visibleLayers = useGlobalStore.getState().overlays.filter((l) => l.visible)
      let matchedSmuId: number | null = null
      if (visibleLayers.length > 0 && point) {
        let matchedLabel: string | null = null

        // Index 0 is visually on top, so evaluate visible layers in stack order
        for (const layer of visibleLayers) {
          const features = scientificRenderingEngine.queryRenderedFeatures(point, [layer.id])
          if (features && features.length > 0) {
            const props = features[0].properties || {}
            const label = formatLayerHoverValue(layer, props)
            if (label !== null) {
              matchedLabel = label
              matchedSmuId = props.smu_id ?? null
              break
            }
          }
        }

        setHoverProperties((prev) => (prev === matchedLabel ? prev : matchedLabel))
        setHoverSmuId((prev) => (prev === matchedSmuId ? prev : matchedSmuId))
      } else {
        setHoverProperties((prev) => (prev === null ? prev : null))
        setHoverSmuId((prev) => (prev === null ? prev : null))
      }

      cancelDwellPrefetch()
      const state = useGlobalStore.getState()
      if (
        e.coordinate &&
        state.mapToolMode === 'inspect' &&
        (visibleLayers.length === 0 || matchedSmuId !== null)
      ) {
        const dwellKey = `${e.coordinate.latitude.toFixed(3)},${e.coordinate.longitude.toFixed(3)}`
        if (lastPrefetchKeyRef.current !== dwellKey) {
          const coordSnapshot = e.coordinate
          dwellTimerRef.current = setTimeout(() => {
            dwellTimerRef.current = null
            if (isPanningRef.current || isZoomingRef.current) return
            lastPrefetchKeyRef.current = dwellKey
            const controller = new AbortController()
            dwellAbortRef.current = controller
            void soilApi.getSoilObservation(coordSnapshot, controller.signal).catch(() => {})
          }, 260)
        }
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
      cancelDwellPrefetch()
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
      cancelDwellPrefetch()
    }
  }, [mapReadyGen])

  const formattedCoord = hoverCoord
    ? formatCoordinatePair(hoverCoord.latitude, hoverCoord.longitude, coordFormat, 4)
    : null

  return (
    <>
      {/* Region 6: Unobtrusive single-line dynamic status bar anchored bottom-left; yields on narrow screens while drawing */}
      <div
        className={`absolute bottom-3 md:bottom-4 left-3 md:left-4 z-20 ${
          mapToolMode !== 'inspect' ? 'hidden lg:flex' : 'flex'
        } items-center gap-2 px-2.5 py-1 bg-theme-panel backdrop-blur-sm border border-theme-border rounded-lg shadow-premium pointer-events-auto select-none text-[10px] font-mono text-theme-text-sec max-w-[calc(100vw-4.5rem)] md:max-w-[calc(100vw-16rem)]`}
      >
        {hoverProperties && (
          <>
            <span className="inline-flex items-center gap-1 text-teal-800 dark:text-teal-300 font-bold max-w-[240px]">
              <span className="w-1.5 h-1.5 rounded-full bg-teal-500 shrink-0" aria-hidden="true" />
              <span className="leading-tight">{hoverProperties}</span>
            </span>
            <span className="text-theme-border">|</span>
          </>
        )}
        <span className="whitespace-nowrap">
          {formattedCoord
            ? `${formattedCoord.latText}, ${formattedCoord.lonText}`
            : 'Click map to inspect'}
        </span>
        <span className="hidden sm:inline text-theme-border">|</span>
        <span className="hidden sm:inline">{scaleString}</span>
        <span className="hidden lg:inline text-theme-border">|</span>
        <span className="hidden lg:inline" title={`Canvas: ${mapProjection === 'globe' ? '3D Globe (WGS84)' : projection} · Source grid: EPSG:4326`}>
          {mapProjection === 'globe' ? '3D Globe (WGS84)' : `${projection} (Mercator)`}
        </span>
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
          className="px-2.5 py-1.5 bg-theme-panel backdrop-blur-md border border-theme-border/80 rounded-xl shadow-premium text-[11px] font-sans text-theme-text flex flex-col gap-0.5 select-none"
        >
          <div className="font-bold text-theme-text">{hoverProperties}</div>
          {hoverSmuId !== null && (
            <div className="text-[9.5px] font-mono text-theme-text-muted">SMU {hoverSmuId}</div>
          )}
        </div>
      )}
    </>
  )
})
MapHoverOverlay.displayName = 'MapHoverOverlay'
