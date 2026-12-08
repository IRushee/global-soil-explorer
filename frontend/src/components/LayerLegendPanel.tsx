import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Eye,
  EyeOff,
  Sliders,
  Info,
  ChevronDown,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  Search,
  X,
  Download,
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { logger } from '../utils/logger'
import { downloadTextFile } from '../utils/gisFormats'

const DEPTH_HORIZONS = [
  { id: 'D1', range: '0–20 cm', label: 'Topsoil' },
  { id: 'D2', range: '20–40 cm', label: 'Sub-top' },
  { id: 'D3', range: '40–60 cm', label: 'Upper Sub' },
  { id: 'D4', range: '60–80 cm', label: 'Mid Sub' },
  { id: 'D5', range: '80–100 cm', label: 'Lower Sub' },
  { id: 'D6', range: '100–150 cm', label: 'Deep' },
  { id: 'D7', range: '150–200 cm', label: 'Substratum' },
]

const STARTER_PRESETS: Array<{ id: string; label: string }> = [
  { id: 'hwsd_texture', label: 'Texture' },
  { id: 'hwsd_ph', label: 'Soil pH' },
  { id: 'hwsd_oc', label: 'Organic C' },
  { id: 'hwsd_wrb', label: 'WRB Taxa' },
]

const CATEGORY_TABS: Array<{ id: 'all' | 'physical' | 'chemical' | 'taxonomy'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'physical', label: 'Physical' },
  { id: 'chemical', label: 'Chemical' },
  { id: 'taxonomy', label: 'Hydrology' },
]

const CATEGORIES_META: Record<string, string> = {
  physical: 'Physical',
  chemical: 'Chemical',
  taxonomy: 'Hydrology & Taxonomy',
}

export const LayerLegendPanel: React.FC = React.memo(() => {
  const { overlays, setOverlays, activeDepthHorizon, setActiveDepthHorizon, layerValueFilters, setLayerValueFilter } =
    useGlobalStore(
      useShallow((s) => ({
        overlays: s.overlays,
        setOverlays: s.setOverlays,
        activeDepthHorizon: s.activeDepthHorizon,
        setActiveDepthHorizon: s.setActiveDepthHorizon,
        layerValueFilters: s.layerValueFilters,
        setLayerValueFilter: s.setLayerValueFilter,
      }))
    )

  const [activeLayerId, setActiveLayerId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState<'all' | 'physical' | 'chemical' | 'taxonomy'>('all')
  const [showActiveOnly, setShowActiveOnly] = useState(false)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    physical: true,
    chemical: true,
    taxonomy: true,
  })
  const [expandedMetadata, setExpandedMetadata] = useState<Record<string, boolean>>({})
  const [expandedOptions, setExpandedOptions] = useState<Record<string, boolean>>({})

  // Set default active layer dynamically on mount/load
  useEffect(() => {
    if (!activeLayerId && overlays.length > 0) {
      setActiveLayerId(overlays[0].id)
    }
  }, [overlays, activeLayerId])

  const handleDepthHorizonChange = useCallback(
    (horizonId: string) => {
      setActiveDepthHorizon(horizonId)
    },
    [setActiveDepthHorizon]
  )

  const visibleCount = useMemo(
    () => overlays.filter((l) => l.visible).length,
    [overlays]
  )

  const filteredOverlays = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return overlays.filter((layer) => {
      if (showActiveOnly && !layer.visible) return false
      if (activeCategory !== 'all' && layer.category !== activeCategory) return false
      if (!q) return true
      const std = String(layer.scientificMetadata?.classificationStandard || '').toLowerCase()
      const col = String(layer.scientificMetadata?.sourceColumn || '').toLowerCase()
      return (
        layer.title.toLowerCase().includes(q) ||
        layer.description.toLowerCase().includes(q) ||
        layer.id.toLowerCase().includes(q) ||
        std.includes(q) ||
        col.includes(q)
      )
    })
  }, [overlays, searchQuery, activeCategory, showActiveOnly])

  const categories = useMemo(() => {
    return Object.entries(CATEGORIES_META)
      .map(([id, name]) => {
        const layers = filteredOverlays.filter((l) => l.category === id)
        return { id, name, layerIds: layers.map((l) => l.id), layers }
      })
      .filter((cat) => cat.layerIds.length > 0)
  }, [filteredOverlays])

  const visibleOverlays = useMemo(() => overlays.filter((l) => l.visible), [overlays])
  const hasVisibleDepthLayer = useMemo(
    () => visibleOverlays.some((l) => l.depthDependent !== false),
    [visibleOverlays]
  )

  const activeHorizonInfo = useMemo(
    () => DEPTH_HORIZONS.find((h) => h.id === activeDepthHorizon),
    [activeDepthHorizon]
  )

  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }))
  }, [])

  const toggleMetadata = useCallback((layerId: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setExpandedMetadata((prev) => ({ ...prev, [layerId]: !prev[layerId] }))
  }, [])

  const toggleLayerVisibility = useCallback(
    (layerId: string, e: React.MouseEvent) => {
      e.stopPropagation()
      const currentOverlays = useGlobalStore.getState().overlays
      const updated = currentOverlays.map((layer) => {
        if (layer.id === layerId) {
          const nextVisible = !layer.visible
          try {
            scientificRenderingEngine.setLayerVisibility(layerId, nextVisible)
          } catch (err) {
            logger.warn('Failed to update layer visibility in renderer:', err)
          }
          return { ...layer, visible: nextVisible }
        }
        return layer
      })
      setOverlays(updated)
    },
    [setOverlays]
  )

  const changeLayerOpacity = useCallback(
    (layerId: string, opacity: number) => {
      const currentOverlays = useGlobalStore.getState().overlays
      const updated = currentOverlays.map((layer) => {
        if (layer.id === layerId) {
          const targetOpacity = opacity / 100
          try {
            scientificRenderingEngine.setLayerOpacity(layerId, targetOpacity)
          } catch (err) {
            logger.warn('Failed to update layer opacity in renderer:', err)
          }
          return { ...layer, opacity: targetOpacity }
        }
        return layer
      })
      setOverlays(updated)
    },
    [setOverlays]
  )

  const moveLayerOrder = useCallback(
    (layerId: string, direction: 'up' | 'down', e: React.MouseEvent) => {
      e.stopPropagation()
      const currentOverlays = useGlobalStore.getState().overlays
      const index = currentOverlays.findIndex((l) => l.id === layerId)
      if (index === -1) return

      // Swap with the nearest visible neighbor so 1 click changes map draw order immediately
      const step = direction === 'up' ? -1 : 1
      let nextIndex = index + step
      while (nextIndex >= 0 && nextIndex < currentOverlays.length && !currentOverlays[nextIndex].visible) {
        nextIndex += step
      }
      if (nextIndex < 0 || nextIndex >= currentOverlays.length) {
        nextIndex = index + step
      }
      if (nextIndex < 0 || nextIndex >= currentOverlays.length) return

      const updated = [...currentOverlays]
      const temp = updated[index]
      updated[index] = updated[nextIndex]
      updated[nextIndex] = temp

      try {
        scientificRenderingEngine.setLayerOrder(updated.map((l) => l.id))
      } catch (err) {
        logger.warn('Failed to update layer order in renderer:', err)
      }

      setOverlays(updated)
    },
    [setOverlays]
  )

  const soloLayer = useCallback(
    (layerId: string, e: React.MouseEvent) => {
      e.stopPropagation()
      const currentOverlays = useGlobalStore.getState().overlays
      const updated = currentOverlays.map((layer) => {
        const targetVisible = layer.id === layerId
        if (layer.visible !== targetVisible) {
          try {
            scientificRenderingEngine.setLayerVisibility(layer.id, targetVisible)
          } catch (err) {
            logger.warn('Failed to solo layer in renderer:', err)
          }
        }
        return { ...layer, visible: targetVisible }
      })
      setActiveLayerId(layerId)
      setOverlays(updated)
    },
    [setOverlays]
  )

  const batchToggleGroup = useCallback(
    (layerIds: string[], targetVisible: boolean, e: React.MouseEvent) => {
      e.stopPropagation()
      const currentOverlays = useGlobalStore.getState().overlays
      const idSet = new Set(layerIds)
      const updated = currentOverlays.map((layer) => {
        if (idSet.has(layer.id)) {
          try {
            scientificRenderingEngine.setLayerVisibility(layer.id, targetVisible)
          } catch (err) {
            logger.warn('Failed to update layer visibility in renderer:', err)
          }
          return { ...layer, visible: targetVisible }
        }
        return layer
      })
      setOverlays(updated)
    },
    [setOverlays]
  )

  return (
    <div className="flex flex-col gap-3 select-none font-sans">
      {/* Contextual Horizon Depth Selector (only when a depth-varying overlay is active) */}
      {hasVisibleDepthLayer && (
        <div className="pb-2.5 border-b border-theme-border/40 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <h3 className="text-[11px] font-extrabold text-theme-text-muted uppercase tracking-wider whitespace-nowrap">
              Horizon Depth
            </h3>
            <span className="text-[11px] font-mono font-bold text-stone-900 dark:text-teal-400 whitespace-nowrap">
              {activeHorizonInfo?.range} · {activeHorizonInfo?.label}
            </span>
          </div>

          <div
            role="group"
            aria-label="Soil horizon depth selector"
            className="grid grid-cols-7 gap-1 bg-theme-btn-bg/85 p-1 rounded-xl border border-theme-border/50"
          >
            {DEPTH_HORIZONS.map((h) => {
              const isActive = activeDepthHorizon === h.id
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => handleDepthHorizonChange(h.id)}
                  title={`${h.id}: ${h.range} (${h.label})`}
                  aria-label={`Depth horizon ${h.id}: ${h.range} (${h.label})`}
                  aria-pressed={isActive}
                  className={`py-1.5 rounded-lg text-[11px] font-bold font-mono transition-colors cursor-pointer text-center ${
                    isActive
                      ? 'bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-300 shadow-sm'
                      : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-card/60'
                  }`}
                >
                  {h.id}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* One-Click Starter Layers when none are visible */}
      {visibleCount === 0 && !searchQuery && !showActiveOnly && overlays.length > 0 && (
        <div className="pb-2.5 border-b border-theme-border/40 flex flex-col gap-1.5 animate-fade-in">
          <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-theme-text-muted">
            Quick Start Layers
          </span>
          <div className="grid grid-cols-2 gap-1.5">
            {STARTER_PRESETS.filter((p) => overlays.some((l) => l.id === p.id)).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={(e) => soloLayer(preset.id, e)}
                className="px-2.5 py-1.5 rounded-lg bg-theme-btn-bg border border-theme-btn-border text-[11.5px] font-bold text-theme-text hover:border-teal-600/50 dark:hover:border-teal-400/50 transition-colors cursor-pointer text-center leading-tight"
              >
                + {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Stack Order Controls (only shown when 2+ layers are overlaid) */}
      {visibleCount > 1 && (
        <div className="p-2.5 rounded-xl border border-teal-600/30 dark:border-teal-500/30 bg-teal-500/8 flex flex-col gap-2 animate-fade-in">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-black uppercase tracking-wider text-teal-900 dark:text-teal-300 whitespace-nowrap">
              Overlay Stack ({visibleCount})
            </span>
            <button
              type="button"
              onClick={(e) =>
                batchToggleGroup(
                  visibleOverlays.map((l) => l.id),
                  false,
                  e
                )
              }
              className="text-[11px] font-bold text-teal-900 hover:underline dark:text-teal-300 cursor-pointer whitespace-nowrap shrink-0"
            >
              Clear All
            </button>
          </div>
          <div className="flex flex-col gap-1.5">
            {visibleOverlays.map((vl, vIdx) => (
              <div
                key={`active-chip-${vl.id}`}
                className="flex flex-wrap items-center justify-between gap-1 px-2 py-1 rounded-lg bg-theme-card border border-theme-border text-[11.5px] font-semibold text-theme-text"
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/15 dark:border-white/20"
                    style={{ backgroundColor: vl.legend?.colors?.[0] || '#14b8a6' }}
                  />
                  <span className="leading-snug">{vl.title}</span>
                  {vIdx === 0 && visibleCount > 1 && (
                    <span className="text-[9.5px] font-mono uppercase px-1 rounded bg-theme-btn-bg text-theme-text-muted shrink-0">
                      Top
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0 ml-auto">
                  {visibleCount > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={vIdx === 0}
                        onClick={(e) => moveLayerOrder(vl.id, 'up', e)}
                        aria-label={`Move ${vl.title} up`}
                        className={`p-0.5 rounded border text-theme-text-muted ${
                          vIdx === 0
                            ? 'opacity-30 cursor-not-allowed border-transparent'
                            : 'bg-theme-btn-bg border-theme-btn-border hover:text-theme-text cursor-pointer'
                        }`}
                        title="Move Layer Up"
                      >
                        <ArrowUp className="w-3 h-3 stroke-[2]" />
                      </button>
                      <button
                        type="button"
                        disabled={vIdx === visibleCount - 1}
                        onClick={(e) => moveLayerOrder(vl.id, 'down', e)}
                        aria-label={`Move ${vl.title} down`}
                        className={`p-0.5 rounded border text-theme-text-muted ${
                          vIdx === visibleCount - 1
                            ? 'opacity-30 cursor-not-allowed border-transparent'
                            : 'bg-theme-btn-bg border-theme-btn-border hover:text-theme-text cursor-pointer'
                        }`}
                        title="Move Layer Down"
                      >
                        <ArrowDown className="w-3 h-3 stroke-[2]" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => soloLayer(vl.id, e)}
                        aria-label={`Solo ${vl.title}`}
                        className="px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10px] font-bold text-theme-text-muted hover:text-theme-text cursor-pointer"
                        title={`Show only ${vl.title}`}
                      >
                        Solo
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={(e) => toggleLayerVisibility(vl.id, e)}
                    aria-label={`Hide ${vl.title}`}
                    className="p-0.5 rounded hover:bg-theme-btn-bg text-theme-text-muted hover:text-theme-text cursor-pointer"
                    title={`Hide ${vl.title}`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Soil Layers Catalog */}
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-extrabold text-theme-text-muted uppercase tracking-wider">
            Soil Layers
          </h3>
          <div className="flex items-center gap-2 shrink-0">
            {visibleCount === 1 && (
              <button
                type="button"
                onClick={(e) =>
                  batchToggleGroup(
                    visibleOverlays.map((l) => l.id),
                    false,
                    e
                  )
                }
                className="text-[11px] font-bold text-teal-800 dark:text-teal-300 hover:underline cursor-pointer"
              >
                Clear
              </button>
            )}
            <span className="text-[11px] font-mono text-theme-text-muted">
              {visibleCount}/{overlays.length}
            </span>
          </div>
        </div>

        {/* Filter & Category Controls */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-theme-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search 23 layers..."
                aria-label="Filter soil layers"
                className="w-full pl-8 pr-7 py-1.5 text-[12px] bg-theme-btn-bg border border-theme-border rounded-xl text-theme-text placeholder:text-theme-text-muted outline-none focus:border-stone-800 dark:focus:border-teal-400 transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear layer filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-theme-text-muted hover:text-theme-text cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowActiveOnly((prev) => !prev)}
              aria-pressed={showActiveOnly}
              aria-label="Show active layers only"
              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition-colors cursor-pointer shrink-0 ${
                showActiveOnly
                  ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/25 dark:border-teal-400/50 dark:text-teal-300'
                  : 'bg-theme-btn-bg border-theme-border text-theme-text-muted hover:text-theme-text'
              }`}
            >
              Active
            </button>
          </div>

          <div className="grid grid-cols-4 gap-1 bg-theme-btn-bg/70 p-0.5 rounded-xl border border-theme-border/45">
            {CATEGORY_TABS.map((tab) => {
              const selected = activeCategory === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveCategory(tab.id)}
                  aria-pressed={selected}
                  className={`py-1 rounded-lg text-[10.5px] font-bold transition-colors cursor-pointer text-center whitespace-nowrap ${
                    selected
                      ? 'bg-theme-card text-theme-text shadow-sm border border-theme-border/60'
                      : 'text-theme-text-muted hover:text-theme-text'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>
        </div>

        {categories.length === 0 ? (
          <div className="p-3 rounded-xl border border-theme-border/60 bg-theme-btn-bg/30 text-[12px] text-theme-text-muted flex flex-col items-center gap-2 text-center">
            <span>No matching layers.</span>
            {(searchQuery || showActiveOnly || activeCategory !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('')
                  setActiveCategory('all')
                  setShowActiveOnly(false)
                }}
                className="px-2.5 py-1 rounded-lg bg-theme-btn-bg border border-theme-border text-theme-text text-[11px] font-semibold cursor-pointer hover:border-stone-800 dark:hover:border-teal-400"
              >
                Reset
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {categories.map((category) => {
              const isExpanded = expandedGroups[category.id] ?? true

              return (
                <div key={category.id} className="flex flex-col gap-1.5">
                  {/* Category Header */}
                  <div className="flex items-center justify-between py-1 border-b border-theme-border/30">
                    <button
                      type="button"
                      onClick={() => toggleGroup(category.id)}
                      aria-expanded={isExpanded}
                      className="flex items-center gap-1.5 cursor-pointer hover:text-theme-text transition-colors text-theme-text-sec text-left flex-1 min-w-0"
                    >
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-stone-900 dark:text-teal-400 stroke-[2] shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-stone-900 dark:text-teal-400 stroke-[2] shrink-0" />
                      )}
                      <span className="text-[11.5px] font-black uppercase tracking-wider text-theme-text text-left leading-tight">
                        {category.name}
                      </span>
                      <span className="text-[10.5px] font-mono text-theme-text-muted">
                        ({category.layers.length})
                      </span>
                    </button>

                    {category.layers.some((l) => l.visible) && (
                      <button
                        type="button"
                        onClick={(e) => batchToggleGroup(category.layerIds, false, e)}
                        aria-label={`Turn all ${category.name} off`}
                        className="text-[10.5px] font-bold uppercase tracking-wider text-theme-text-muted hover:text-stone-900 dark:hover:text-teal-400 cursor-pointer transition-colors shrink-0"
                      >
                        Off
                      </button>
                    )}
                  </div>

                  {/* Group Layers */}
                  {isExpanded && (
                    <div className="flex flex-col gap-1.5">
                      {category.layers.map((layer) => {
                        const isSelected = activeLayerId === layer.id
                        const isMetaExpanded = !!expandedMetadata[layer.id]
                        const isCategorical = layer.legend?.type === 'categorical'
                        const isStaticDepth = layer.depthDependent === false

                        return (
                          <div
                            key={layer.id}
                            className={`rounded-xl px-2.5 py-2 flex flex-col gap-2 transition-colors duration-150 ${
                              layer.visible || isMetaExpanded
                                ? 'border border-stone-800/60 dark:border-teal-500/40 bg-theme-card/85 shadow-xs'
                                : 'border border-transparent hover:bg-theme-btn-bg/50'
                            }`}
                          >
                            {/* Compact Aligned Layer Row */}
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={(e) => {
                                  setActiveLayerId(layer.id)
                                  toggleLayerVisibility(layer.id, e)
                                }}
                                aria-pressed={layer.visible}
                                className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                                title={layer.description}
                              >
                                <span
                                  className="w-3 h-3 rounded-md shrink-0 border border-black/15 dark:border-white/20"
                                  style={{ backgroundColor: layer.legend?.colors?.[0] || '#14b8a6' }}
                                />
                                <span
                                  className={`text-[12.5px] leading-snug truncate ${
                                    layer.visible || isSelected
                                      ? 'font-bold text-stone-900 dark:text-teal-200'
                                      : 'font-semibold text-theme-text-sec'
                                  }`}
                                >
                                  {layer.title}
                                </span>
                                {layer.units && layer.units !== 'Class' && (
                                  <span className="text-[10px] font-mono text-theme-text-muted shrink-0">
                                    {layer.units}
                                  </span>
                                )}
                                {isStaticDepth && (
                                  <span className="text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-border/60 text-theme-text-muted shrink-0">
                                    Static
                                  </span>
                                )}
                              </button>

                              {/* Clean 2-Button Control Pair */}
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => toggleMetadata(layer.id, e)}
                                  aria-label={`Metadata for ${layer.title}`}
                                  aria-expanded={isMetaExpanded}
                                  className={`p-1 rounded-lg border transition-colors cursor-pointer ${
                                    isMetaExpanded
                                      ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/15 dark:border-teal-400/40 dark:text-teal-300'
                                      : 'bg-theme-btn-bg border-theme-btn-border text-theme-text-muted hover:text-theme-text'
                                  }`}
                                  title="Layer Info"
                                >
                                  <Info className="w-3.5 h-3.5 stroke-[2]" />
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => toggleLayerVisibility(layer.id, e)}
                                  aria-label={layer.visible ? `Hide ${layer.title}` : `Show ${layer.title}`}
                                  aria-pressed={layer.visible}
                                  className={`p-1 rounded-lg border transition-colors duration-150 cursor-pointer ${
                                    layer.visible
                                      ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/15 dark:border-teal-400/40 dark:text-teal-300'
                                      : 'bg-theme-btn-bg border-theme-btn-border text-theme-text-muted hover:text-theme-text'
                                  }`}
                                  title={layer.visible ? 'Hide Layer' : 'Show Layer'}
                                >
                                  {layer.visible ? (
                                    <Eye className="w-3.5 h-3.5 stroke-[2]" />
                                  ) : (
                                    <EyeOff className="w-3.5 h-3.5 stroke-[2]" />
                                  )}
                                </button>
                              </div>
                            </div>

                            {/* Metadata Expanded Card */}
                            {isMetaExpanded && (
                              <div className="text-[11.5px] p-2 bg-theme-btn-bg/30 border border-theme-border-sec rounded-lg flex flex-col gap-1 text-theme-text-sec animate-fade-in font-sans">
                                <div className="flex justify-between gap-2">
                                  <span className="text-theme-text-muted">Dataset:</span>
                                  <span className="font-medium text-right">{layer.dataset}</span>
                                </div>
                                {layer.scientificMetadata?.classificationStandard && (
                                  <div className="flex justify-between gap-2">
                                    <span className="text-theme-text-muted">Standard:</span>
                                    <span className="font-medium text-right">
                                      {layer.scientificMetadata.classificationStandard}
                                    </span>
                                  </div>
                                )}
                                {layer.scientificMetadata?.sourceColumn && (
                                  <div className="flex justify-between gap-2">
                                    <span className="text-theme-text-muted">Column:</span>
                                    <span className="font-mono text-right">
                                      {layer.scientificMetadata.sourceColumn}
                                    </span>
                                  </div>
                                )}
                                <div className="flex justify-between gap-2">
                                  <span className="text-theme-text-muted">Depth:</span>
                                  <span className="text-right">
                                    {layer.scientificMetadata?.depthBasis ||
                                      (isStaticDepth ? 'Profile-level' : 'Horizon (D1–D7)')}
                                  </span>
                                </div>
                                {(layer.scientificMetadata?.description || layer.description) && (
                                  <p className="pt-1 mt-0.5 border-t border-theme-border/30 text-[11px] text-theme-text-muted leading-snug">
                                    {layer.scientificMetadata?.description || layer.description}
                                  </p>
                                )}
                              </div>
                            )}

                            {/* Opacity and Legends */}
                            {layer.visible && (
                              <div className="flex flex-col gap-2 pt-2 border-t border-theme-border-sec animate-fade-in">
                                {/* Balanced Full-Width Opacity Control */}
                                <div className="flex flex-col gap-1.5">
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex items-center gap-1.5 text-[11px] font-bold text-theme-text-muted uppercase tracking-wider whitespace-nowrap shrink-0">
                                      <Sliders className="w-3.5 h-3.5 text-stone-900 dark:text-teal-400 stroke-[2]" />
                                      <span>Opacity</span>
                                      <span className="font-mono text-theme-text">{Math.round(layer.opacity * 100)}%</span>
                                    </div>
                                    <div className="flex items-center gap-0.5 bg-theme-btn-bg p-0.5 rounded-lg border border-theme-btn-border shrink-0">
                                      {[25, 50, 75, 100].map((preset) => {
                                        const isPresetActive = Math.round(layer.opacity * 100) === preset
                                        return (
                                          <button
                                            key={preset}
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              changeLayerOpacity(layer.id, preset)
                                            }}
                                            aria-label={`Set ${layer.title} opacity to ${preset}%`}
                                            aria-pressed={isPresetActive}
                                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold font-mono transition-colors cursor-pointer whitespace-nowrap ${
                                              isPresetActive
                                                ? 'bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-300 shadow-sm'
                                                : 'text-theme-text-muted hover:text-theme-text'
                                            }`}
                                          >
                                            {preset}%
                                          </button>
                                        )
                                      })}
                                    </div>
                                  </div>
                                  <input
                                    type="range"
                                    min="0"
                                    max="100"
                                    value={Math.round(layer.opacity * 100)}
                                    onChange={(e) => changeLayerOpacity(layer.id, parseInt(e.target.value, 10))}
                                    aria-label={`Opacity for ${layer.title}`}
                                    style={{
                                      background: `linear-gradient(to right, #0d9488 ${Math.round(layer.opacity * 100)}%, rgba(148, 163, 184, 0.45) ${Math.round(layer.opacity * 100)}%)`,
                                    }}
                                    className="w-full h-1.5 rounded-lg border border-theme-btn-border appearance-none cursor-pointer accent-stone-900 dark:accent-teal-400"
                                  />
                                </div>

                                {/* Compact Legend Display */}
                                {layer.legend && (
                                  <div className="flex flex-col gap-1.5 pt-1.5 border-t border-theme-border/30">
                                    {!isCategorical && layer.legend.unit && layer.legend.unit !== 'Class' && (
                                      <div className="flex items-center justify-between text-[10.5px] text-theme-text-muted">
                                        <span className="font-bold uppercase tracking-wider">Scale</span>
                                        <span className="font-mono font-semibold">{layer.legend.unit}</span>
                                      </div>
                                    )}

                                    {isCategorical ? (
                                      <div
                                        className={
                                          layer.legend.labels.length === 3
                                            ? 'grid grid-cols-3 gap-1.5'
                                            : layer.legend.labels.length <= 6
                                              ? 'flex flex-wrap items-center gap-x-3.5 gap-y-1.5'
                                              : 'grid grid-cols-1 @[230px]:grid-cols-2 gap-x-2.5 gap-y-1 max-h-40 overflow-y-auto pr-1'
                                        }
                                      >
                                        {layer.legend.labels.map((label: string, idx: number) => (
                                          <div
                                            key={`${layer.id}-cat-${idx}`}
                                            className="flex items-start gap-1.5 min-w-0"
                                            title={label}
                                          >
                                            <span
                                              style={{
                                                backgroundColor: layer.legend.colors[idx] || '#94a3b8',
                                              }}
                                              className="w-3 h-3 mt-0.5 rounded-sm shrink-0 border border-black/15 dark:border-white/20"
                                            />
                                            <span className="text-[11px] font-medium text-theme-text-sec leading-snug">
                                              {label}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <>
                                        <div
                                          style={{
                                            background: `linear-gradient(to right, ${layer.legend.colors.join(', ')})`,
                                          }}
                                          className="h-2 w-full rounded-full border border-black/10 dark:border-white/10 shadow-inner"
                                        />
                                        <div className="flex justify-between text-[11px] font-mono text-theme-text-muted font-bold">
                                          {layer.legend.labels.map((label: string, idx: number) => (
                                            <span key={idx}>{label}</span>
                                          ))}
                                        </div>
                                      </>
                                    )}

                                    {(() => {
                                      const isOptOpen = !!expandedOptions[layer.id]
                                      const currentFilter = layerValueFilters[layer.id] || { min: null, max: null }
                                      const filterProp = layer.styleRule?.property
                                      return (
                                        <div className="pt-1 border-t border-theme-border/30 flex flex-col gap-1.5">
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              setExpandedOptions((prev) => ({ ...prev, [layer.id]: !isOptOpen }))
                                            }}
                                            aria-expanded={isOptOpen}
                                            className="flex items-center justify-between text-[10.5px] font-bold text-theme-text-muted hover:text-theme-text cursor-pointer"
                                          >
                                            <span>{filterProp ? 'Filter & Export' : 'Export Layer'}</span>
                                            {isOptOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                          </button>

                                          {isOptOpen && (
                                            <div className="flex flex-col gap-1.5 pt-0.5 animate-fade-in">
                                              {filterProp && (
                                                <div className="flex items-center justify-between gap-1.5">
                                                  <span className="text-[10px] font-bold uppercase tracking-wider text-theme-text-muted shrink-0">
                                                    Range
                                                  </span>
                                                  <div className="flex items-center gap-1">
                                                    <input
                                                      type="number"
                                                      step="any"
                                                      placeholder="Min"
                                                      aria-label={`Minimum value filter for ${layer.title}`}
                                                      value={currentFilter.min ?? ''}
                                                      onChange={(e) => {
                                                        const nextMin = e.target.value === '' ? null : Number(e.target.value)
                                                        setLayerValueFilter(layer.id, nextMin, currentFilter.max)
                                                        scientificRenderingEngine.setLayerValueFilter(layer.id, filterProp, nextMin, currentFilter.max)
                                                      }}
                                                      className="w-14 px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-mono text-theme-text outline-none"
                                                    />
                                                    <span className="text-theme-text-muted text-[10px]">–</span>
                                                    <input
                                                      type="number"
                                                      step="any"
                                                      placeholder="Max"
                                                      aria-label={`Maximum value filter for ${layer.title}`}
                                                      value={currentFilter.max ?? ''}
                                                      onChange={(e) => {
                                                        const nextMax = e.target.value === '' ? null : Number(e.target.value)
                                                        setLayerValueFilter(layer.id, currentFilter.min, nextMax)
                                                        scientificRenderingEngine.setLayerValueFilter(layer.id, filterProp, currentFilter.min, nextMax)
                                                      }}
                                                      className="w-14 px-1.5 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-mono text-theme-text outline-none"
                                                    />
                                                  </div>
                                                </div>
                                              )}

                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation()
                                                  const fc = scientificRenderingEngine.exportRenderedLayerGeoJson(layer.id)
                                                  if (!fc || !fc.features?.length) return
                                                  downloadTextFile(
                                                    JSON.stringify(fc, null, 2),
                                                    `${layer.id}_viewport.geojson`,
                                                    'application/geo+json;charset=utf-8;'
                                                  )
                                                }}
                                                className="self-start inline-flex items-center gap-1 px-2 py-0.5 rounded bg-theme-btn-bg border border-theme-btn-border text-[10.5px] font-bold text-theme-text-sec hover:text-theme-text cursor-pointer"
                                                title="Export currently rendered vector polygons in viewport as GeoJSON"
                                              >
                                                <Download className="w-3 h-3" />
                                                Export Viewport GeoJSON
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      )
                                    })()}
                                  </div>
                                )}
                              </div>
                            )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      </div>
    </div>
  )
})
LayerLegendPanel.displayName = 'LayerLegendPanel'
