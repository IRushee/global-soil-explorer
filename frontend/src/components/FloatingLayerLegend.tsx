import React, { useCallback, useMemo, useState } from 'react'
import { ChevronDown, Layers, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { formatDepthInterval } from '../utils/formatters'
import { logger } from '../utils/logger'
import {
  computeLegendStopPosition,
  resolveObservationOverlayValue,
} from '../utils/soilIndices'

const HORIZONS: Array<{ id: string; topCm: number; bottomCm: number }> = [
  { id: 'D1', topCm: 0, bottomCm: 20 },
  { id: 'D2', topCm: 20, bottomCm: 40 },
  { id: 'D3', topCm: 40, bottomCm: 60 },
  { id: 'D4', topCm: 60, bottomCm: 80 },
  { id: 'D5', topCm: 80, bottomCm: 100 },
  { id: 'D6', topCm: 100, bottomCm: 150 },
  { id: 'D7', topCm: 150, bottomCm: 200 },
]

interface FloatingLayerLegendProps {
  onOpenLayers: () => void
  rightOffsetPx?: number
  hiddenOnMobile?: boolean
  embeddedInDock?: boolean
  hideCollapsedPill?: boolean
}

/**
 * Floating bottom-right legend card for the topmost visible map overlay.
 */
export const FloatingLayerLegend: React.FC<FloatingLayerLegendProps> = React.memo(({
  onOpenLayers,
  rightOffsetPx,
  hiddenOnMobile = false,
  embeddedInDock = false,
  hideCollapsedPill = false,
}) => {
  const {
    overlays,
    setOverlays,
    sidebarOpen,
    activeDepthHorizon,
    setActiveDepthHorizon,
    depthUnits,
    activeObservation,
  } = useGlobalStore(
    useShallow((s) => ({
      overlays: s.overlays,
      setOverlays: s.setOverlays,
      sidebarOpen: s.sidebarOpen,
      activeDepthHorizon: s.activeDepthHorizon,
      setActiveDepthHorizon: s.setActiveDepthHorizon,
      depthUnits: s.depthUnits,
      activeObservation: s.activeObservation,
    }))
  )

  const visibleLayers = useMemo(() => overlays.filter((l) => l.visible), [overlays])
  const topLayer = visibleLayers.length > 0 ? visibleLayers[0] : null
  const [isExpanded, setIsExpanded] = useState(false)

  const siteReadout = useMemo(
    () =>
      topLayer
        ? resolveObservationOverlayValue(activeObservation, topLayer.id, activeDepthHorizon)
        : { numericValue: null, display: null },
    [activeObservation, topLayer, activeDepthHorizon]
  )
  const pinPct = useMemo(() => {
    if (!topLayer?.legend || topLayer.legend.type === 'categorical') return null
    const stops = topLayer.legend.values as number[] | undefined
    if (siteReadout.numericValue === null || !stops || stops.length < 2) return null
    return computeLegendStopPosition(siteReadout.numericValue, stops)
  }, [topLayer, siteReadout.numericValue])

  const handleHideTopLayer = useCallback(() => {
    if (!topLayer) return
    try {
      scientificRenderingEngine.updateLayer(topLayer.id, { visible: false })
    } catch (err) {
      logger.warn('Failed to hide overlay from floating legend:', err)
    }
    const latest = useGlobalStore.getState().overlays
    setOverlays(latest.map((l) => (l.id === topLayer.id ? { ...l, visible: false } : l)))
  }, [topLayer, setOverlays])

  if (!topLayer) return null

  const positionStyle = !embeddedInDock && rightOffsetPx !== undefined ? { right: `${rightOffsetPx}px` } : undefined
  const mobileVisibilityClass = hiddenOnMobile ? 'hidden md:flex' : 'flex'

  if (sidebarOpen || !isExpanded) {
    if (sidebarOpen && hideCollapsedPill) return null
    return (
      <div
        role="region"
        aria-label="Active Map Layer Legend"
        style={positionStyle}
        className={`${
          embeddedInDock
            ? 'relative max-w-[15rem]'
            : 'absolute bottom-10 right-3 md:right-4 z-20 max-w-xs'
        } ${mobileVisibilityClass} items-center gap-1.5 px-3 py-1.5 bg-theme-panel backdrop-blur-sm border border-theme-border rounded-full shadow-premium pointer-events-auto select-none transition-[transform,opacity] duration-300`}
      >
        <button
          type="button"
          onClick={sidebarOpen ? onOpenLayers : () => setIsExpanded(true)}
          className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
          title={sidebarOpen ? 'Open Layers Sidebar' : 'Expand Layer Legend'}
          aria-label={sidebarOpen ? 'Open Layers Sidebar' : 'Expand Layer Legend'}
        >
          <Layers className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
          <span className="text-[12px] font-bold text-theme-text leading-tight">{topLayer.title}</span>
          <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-theme-btn-bg text-theme-text-sec shrink-0">
            {topLayer.depthDependent === false ? 'Static' : activeDepthHorizon}
          </span>
        </button>
        <button
          type="button"
          onClick={handleHideTopLayer}
          className="p-0.5 rounded-full text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg cursor-pointer shrink-0"
          title="Hide Active Overlay"
          aria-label={`Hide ${topLayer.title}`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    )
  }

  const legend = topLayer.legend
  const colors = legend?.colors || []
  const labels = legend?.labels || []
  const isCategorical = legend?.type === 'categorical'
  const continuousLabels =
    labels.length >= 3
      ? [labels[0], labels[Math.floor(labels.length / 2)], labels[labels.length - 1]]
      : labels

  return (
    <div
      role="region"
      aria-label="Active Map Layer Legend"
      style={positionStyle}
      className={`${
        embeddedInDock
          ? 'relative w-[calc(100vw-7.5rem)] sm:w-72'
          : 'absolute bottom-10 right-3 md:right-4 z-20 w-[calc(100vw-1.5rem)] max-w-xs'
      } ${mobileVisibilityClass} flex-col gap-2 p-3 bg-theme-panel backdrop-blur-sm border border-theme-border rounded-2xl shadow-premium pointer-events-auto select-none animate-fade-in transition-[transform,opacity] duration-300`}
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[12px] font-extrabold text-theme-text leading-tight">
              {topLayer.title}
            </span>
            {topLayer.depthDependent === false && (
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-theme-text-muted shrink-0">
                Static
              </span>
            )}
            {topLayer.units && (
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-theme-text-sec shrink-0">
                {topLayer.units}
              </span>
            )}
            {visibleLayers.length > 1 && (
              <span className="text-[10px] font-mono font-semibold text-theme-text-muted shrink-0">
                +{visibleLayers.length - 1}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setIsExpanded(false)}
            className="p-1 rounded-lg text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg transition-colors cursor-pointer"
            title="Collapse Legend"
            aria-label="Collapse Layer Legend"
          >
            <ChevronDown className="w-3.5 h-3.5 stroke-[2]" />
          </button>
          <button
            type="button"
            onClick={onOpenLayers}
            className="p-1 rounded-lg text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg transition-colors cursor-pointer"
            title="Open Layers Panel"
            aria-label="Open Layers Panel"
          >
            <Layers className="w-3.5 h-3.5 stroke-[2]" />
          </button>
          <button
            type="button"
            onClick={handleHideTopLayer}
            className="p-1 rounded-lg text-theme-text-muted hover:text-theme-text hover:bg-theme-btn-bg transition-colors cursor-pointer"
            title="Hide Active Overlay"
            aria-label={`Hide ${topLayer.title}`}
          >
            <X className="w-3.5 h-3.5 stroke-[2]" />
          </button>
        </div>
      </div>

      {/* Swatches or Gradient Bar */}
      {legend && colors.length > 0 && (
        isCategorical ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {colors.map((color, idx) => {
              const label = labels[idx] ?? ''
              const val = (legend.values as Array<number | string> | undefined)?.[idx]
              const matchStr = siteReadout.categoryMatch?.toLowerCase() ?? ''
              const isMatched =
                Boolean(siteReadout.display) &&
                ((siteReadout.numericValue !== null && val === siteReadout.numericValue) ||
                  (matchStr !== '' &&
                    (label.toLowerCase().includes(matchStr) ||
                      matchStr.includes(label.toLowerCase()))))
              return (
                <div
                  key={`${color}-${idx}`}
                  className={`flex items-center gap-1.5 rounded px-1 -mx-1 ${
                    isMatched
                      ? 'bg-teal-500/15 ring-1 ring-teal-600/50 dark:ring-teal-400/60'
                      : ''
                  }`}
                >
                  <span
                    className="w-3 h-3 rounded-sm border border-black/20 dark:border-white/20 shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <span
                    className={`text-[11px] ${
                      isMatched
                        ? 'font-bold text-teal-800 dark:text-teal-200'
                        : 'font-medium text-theme-text-sec'
                    }`}
                  >
                    {label}
                  </span>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {siteReadout.display && (
              <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-teal-800 dark:text-teal-300 font-bold">
                <span className="uppercase tracking-wider text-[9.5px] text-theme-text-muted">
                  Selected site
                </span>
                <span>{siteReadout.display}</span>
              </div>
            )}
            <div className="relative flex items-center">
              <div
                className="h-2.5 w-full rounded-full border border-black/15 dark:border-white/15"
                style={{ background: `linear-gradient(to right, ${colors.join(', ')})` }}
              />
              {pinPct !== null && (
                <span
                  aria-label={`Selected site value ${siteReadout.display ?? ''}`}
                  style={{ left: `${pinPct}%` }}
                  className="absolute -translate-x-1/2 w-2.5 h-3.5 rounded-sm bg-stone-950 dark:bg-white border-2 border-white dark:border-stone-950 shadow-sm pointer-events-none"
                />
              )}
            </div>
            {continuousLabels.length > 0 && (
              <div className="flex items-center justify-between text-[11px] font-mono font-bold text-theme-text-muted tabular-nums">
                {continuousLabels.map((lbl, idx) => (
                  <span key={`${lbl}-${idx}`}>{lbl}</span>
                ))}
              </div>
            )}
          </div>
        )
      )}

      {/* Horizon Switcher (only shown for depth-dependent layers) */}
      {topLayer.depthDependent !== false && (
        <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-theme-border-sec">
          <span className="text-[10px] font-bold uppercase tracking-wider text-theme-text-muted shrink-0">
            Depth
          </span>
          <div className="flex-1 grid grid-cols-7 gap-0.5 bg-theme-btn-bg p-0.5 rounded-lg border border-theme-btn-border min-w-0">
            {HORIZONS.map((h) => {
              const isActive = activeDepthHorizon === h.id
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => setActiveDepthHorizon(h.id)}
                  aria-pressed={isActive}
                  aria-label={`Horizon ${h.id} (${formatDepthInterval(h.topCm, h.bottomCm, depthUnits)})`}
                  title={`${h.id}: ${formatDepthInterval(h.topCm, h.bottomCm, depthUnits)}`}
                  className={`px-0.5 py-0.5 rounded text-[10px] font-mono font-bold transition-colors cursor-pointer text-center min-w-0 ${
                    isActive
                      ? 'bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-300'
                      : 'text-theme-text-muted hover:text-theme-text'
                  }`}
                >
                  {h.id}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
})

FloatingLayerLegend.displayName = 'FloatingLayerLegend'
