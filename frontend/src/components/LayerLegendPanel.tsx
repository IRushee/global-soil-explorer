import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Eye, EyeOff, Sliders, Info, ChevronDown, ChevronRight, ArrowUp, ArrowDown } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGlobalStore } from '../store'
import { scientificRenderingEngine } from '../map/renderingEngine'
import { logger } from '../utils/logger'

const DEPTH_HORIZONS = [
  { id: 'D1', range: '0–20 cm', label: 'Topsoil' },
  { id: 'D2', range: '20–40 cm', label: 'Sub-top' },
  { id: 'D3', range: '40–60 cm', label: 'Upper Sub' },
  { id: 'D4', range: '60–80 cm', label: 'Mid Sub' },
  { id: 'D5', range: '80–100 cm', label: 'Lower Sub' },
  { id: 'D6', range: '100–150 cm', label: 'Deep' },
  { id: 'D7', range: '150–200 cm', label: 'Substratum' }
]

const PALETTE_PRESETS: Record<string, string[]> = {
  'Default': [],
  'Viridis': ['#440154', '#3b528b', '#21908d', '#5dc863', '#fde725'],
  'Plasma': ['#0d0887', '#6a00a8', '#b12a90', '#e16462', '#fca636', '#f0f921'],
  'Magma': ['#000004', '#51127c', '#b73779', '#fc8961', '#fcfdbf'],
  'Soil Natural': ['#fef0d9', '#fdcc8a', '#fc8d59', '#e34a33', '#b30000']
}

const CATEGORIES_META: Record<string, string> = {
  physical: 'Physical Soil Layers',
  chemical: 'Chemical Soil Layers',
  taxonomy: 'Hydrology & Taxonomy'
}

export const LayerLegendPanel: React.FC = React.memo(() => {
  const { overlays, setOverlays, activeDepthHorizon, setActiveDepthHorizon } = useGlobalStore(
    useShallow((s) => ({
      overlays: s.overlays,
      setOverlays: s.setOverlays,
      activeDepthHorizon: s.activeDepthHorizon,
      setActiveDepthHorizon: s.setActiveDepthHorizon,
    }))
  )
  const [activeLayerId, setActiveLayerId] = useState<string | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    physical: true,
    chemical: true,
    taxonomy: true
  })
  const [expandedMetadata, setExpandedMetadata] = useState<Record<string, boolean>>({})

  const changePalettePreset = useCallback((layerId: string, presetName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    const targetColors = PALETTE_PRESETS[presetName]
    const currentOverlays = useGlobalStore.getState().overlays
    const updated = currentOverlays.map((layer) => {
      if (layer.id === layerId && layer.styleRule) {
        let newStyleRule = { ...layer.styleRule }
        if (targetColors && targetColors.length > 0) {
          newStyleRule = {
            ...newStyleRule,
            colorRamp: {
              ...newStyleRule.colorRamp,
              colors: targetColors
            }
          }
        }
        try {
          scientificRenderingEngine.setLayerStyle(layerId, newStyleRule)
        } catch (err) {
          logger.warn('Failed to update layer palette style in renderer:', err)
        }
        return {
          ...layer,
          styleRule: newStyleRule,
          legend: layer.legend ? { ...layer.legend, colors: targetColors.length > 0 ? targetColors : layer.legend.colors } : layer.legend
        }
      }
      return layer
    })
    setOverlays(updated)
  }, [setOverlays])

  // Set default active layer dynamically on mount/load
  useEffect(() => {
    if (!activeLayerId && overlays.length > 0) {
      setActiveLayerId(overlays[0].id)
    }
  }, [overlays, activeLayerId])

  const categories = useMemo(() => {
    return Object.entries(CATEGORIES_META)
      .map(([id, name]) => {
        const layers = overlays.filter((l) => l.category === id)
        return { id, name, layerIds: layers.map((l) => l.id), layers }
      })
      .filter((cat) => cat.layerIds.length > 0)
  }, [overlays])

  const layerIndexById = useMemo(() => {
    const map = new Map<string, number>()
    overlays.forEach((l, idx) => map.set(l.id, idx))
    return map
  }, [overlays])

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

  const toggleLayerVisibility = useCallback((layerId: string, e: React.MouseEvent) => {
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
  }, [setOverlays])

  const changeLayerOpacity = useCallback((layerId: string, opacity: number) => {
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
  }, [setOverlays])

  const moveLayerOrder = useCallback((layerId: string, direction: 'up' | 'down', e: React.MouseEvent) => {
    e.stopPropagation()
    const currentOverlays = useGlobalStore.getState().overlays
    const index = currentOverlays.findIndex((l) => l.id === layerId)
    if (index === -1) return

    const nextIndex = direction === 'up' ? index - 1 : index + 1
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
  }, [setOverlays])

  const batchToggleGroup = useCallback((layerIds: string[], targetVisible: boolean, e: React.MouseEvent) => {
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
  }, [setOverlays])

  return (
    <div className="flex flex-col gap-3.5 select-none font-sans">
      <div className="flex flex-col gap-1.5 pb-2 border-b border-theme-border/40">
        <div className="flex items-center justify-between">
          <h3 className="text-[12px] font-black text-theme-text-muted uppercase tracking-wider">
            Soil Horizon Depth
          </h3>
          <span className="text-[11px] font-mono font-bold text-stone-900 dark:text-teal-400">
            {activeHorizonInfo?.range} ({activeHorizonInfo?.label})
          </span>
        </div>

        {/* Depth Horizon Segment Chips */}
        <div className="grid grid-cols-7 gap-1 bg-theme-btn-bg p-1 rounded-xl border border-theme-border/40">
          {DEPTH_HORIZONS.map((h) => {
            const isActive = activeDepthHorizon === h.id
            return (
              <button
                key={h.id}
                onClick={() => setActiveDepthHorizon(h.id)}
                title={`${h.id}: ${h.range} (${h.label})`}
                className={`py-1 rounded-lg text-[11px] font-bold font-mono transition-all cursor-pointer text-center ${
                  isActive
                    ? 'bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-300 shadow-sm'
                    : 'text-theme-text-muted hover:text-theme-text hover:bg-theme-card/50'
                }`}
              >
                {h.id}
              </button>
            )
          })}
        </div>
      </div>

      <h3 className="text-[12px] font-black text-theme-text-muted uppercase tracking-wider mb-0.5 border-b border-theme-border/30 pb-1.5">
        Thematic Overlays & Legends
      </h3>
      <div className="flex flex-col gap-3">
        {categories.map((category) => {
          const isExpanded = expandedGroups[category.id]

          return (
            <div key={category.id} className="flex flex-col gap-2">
              {/* Category Header */}
              <div
                onClick={() => toggleGroup(category.id)}
                className="flex items-center justify-between cursor-pointer py-1 border-b border-theme-border/30 hover:text-theme-text transition-colors text-theme-text-sec"
              >
                <div className="flex items-center gap-1.5">
                  {isExpanded ? <ChevronDown className="w-4 h-4 text-stone-900 dark:text-teal-400 stroke-[2]" /> : <ChevronRight className="w-4 h-4 text-stone-900 dark:text-teal-400 stroke-[2]" />}
                  <h3 className="text-[13px] font-black uppercase tracking-wider text-theme-text">
                    {category.name}
                  </h3>
                </div>

                {/* Batch toggles */}
                <div className="flex items-center gap-2 text-[12px] font-bold uppercase tracking-wider text-theme-text-muted">
                  <button
                    onClick={(e) => batchToggleGroup(category.layerIds, true, e)}
                    className="hover:text-stone-900 dark:hover:text-teal-400 cursor-pointer transition-colors"
                  >
                    All On
                  </button>
                  <span className="text-theme-border/50">|</span>
                  <button
                    onClick={(e) => batchToggleGroup(category.layerIds, false, e)}
                    className="hover:text-stone-900 dark:hover:text-teal-400 cursor-pointer transition-colors"
                  >
                    All Off
                  </button>
                </div>
              </div>

              {/* Group Layers */}
              {isExpanded && (
                <div className="flex flex-col gap-2 pl-1">
                  {category.layers.map((layer) => {
                    const isSelected = activeLayerId === layer.id
                    const isMetaExpanded = !!expandedMetadata[layer.id]
                    const rawIdx = layerIndexById.get(layer.id) ?? -1
                    const canMoveUp = rawIdx > 0
                    const canMoveDown = rawIdx < overlays.length - 1

                    return (
                      <div
                        key={layer.id}
                        onClick={() => setActiveLayerId(layer.id)}
                        className={`border rounded-xl p-2.5 hover-float bg-theme-card/30 flex flex-col gap-2 transition-all duration-180 shadow-premium dark:shadow-none cursor-pointer ${
                          isSelected
                            ? 'border-stone-800 ring-1 ring-stone-800 dark:border-teal-500/40 dark:ring-1 dark:ring-teal-500/10'
                            : 'border-theme-border hover:border-theme-border/80'
                        }`}
                      >
                        {/* Title Bar */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-col gap-0.5 flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className={`text-[13px] font-extrabold truncate leading-tight ${isSelected ? 'text-stone-900 dark:text-teal-200' : 'text-theme-text-sec'}`}>
                                {layer.title}
                              </span>
                              {isSelected && (
                                <span className="text-[12px] font-extrabold px-1.5 py-0.2 bg-stone-900 text-white dark:bg-teal-500/20 dark:text-teal-300 rounded-md shadow-sm">
                                  ACTIVE
                                </span>
                              )}
                            </div>
                            <span className="text-[13px] text-theme-text-muted leading-tight truncate">
                              {layer.description}
                            </span>
                          </div>

                          {/* Controls Row */}
                          <div className="flex items-center gap-1">
                            <button
                              disabled={!canMoveUp}
                              onClick={(e) => moveLayerOrder(layer.id, 'up', e)}
                              className={`p-1 rounded-lg border transition-all cursor-pointer ${
                                canMoveUp
                                  ? 'bg-theme-btn-bg border-theme-btn-border text-theme-text hover:text-stone-900 dark:hover:text-teal-300'
                                  : 'opacity-30 cursor-not-allowed text-theme-text-muted'
                              }`}
                              title="Move Layer Up"
                            >
                              <ArrowUp className="w-3.5 h-3.5 stroke-[2]" />
                            </button>

                            <button
                              disabled={!canMoveDown}
                              onClick={(e) => moveLayerOrder(layer.id, 'down', e)}
                              className={`p-1 rounded-lg border transition-all cursor-pointer ${
                                canMoveDown
                                  ? 'bg-theme-btn-bg border-theme-btn-border text-theme-text hover:text-stone-900 dark:hover:text-teal-300'
                                  : 'opacity-30 cursor-not-allowed text-theme-text-muted'
                              }`}
                              title="Move Layer Down"
                            >
                              <ArrowDown className="w-3.5 h-3.5 stroke-[2]" />
                            </button>

                            <button
                              onClick={(e) => toggleMetadata(layer.id, e)}
                              className={`p-1 rounded-lg border transition-all cursor-pointer ${
                                isMetaExpanded
                                  ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/10 dark:border-teal-500/20 dark:text-teal-300'
                                  : 'bg-theme-btn-bg border-theme-btn-border text-theme-text-muted hover:text-theme-text'
                              }`}
                              title="Show Layer Metadata"
                            >
                              <Info className="w-3.5 h-3.5 stroke-[2]" />
                            </button>

                            <button
                              onClick={(e) => toggleLayerVisibility(layer.id, e)}
                              className={`p-1 rounded-lg border transition-all duration-180 cursor-pointer ${
                                layer.visible
                                  ? 'bg-stone-900 text-white border-stone-900 dark:bg-teal-500/10 dark:border-teal-500/20 dark:text-teal-300'
                                  : 'bg-theme-btn-bg border-theme-btn-border text-theme-text-muted hover:text-theme-text'
                              }`}
                              title={layer.visible ? 'Hide Layer' : 'Show Layer'}
                            >
                              {layer.visible ? <Eye className="w-3.5 h-3.5 stroke-[2]" /> : <EyeOff className="w-3.5 h-3.5 stroke-[2]" />}
                            </button>
                          </div>
                        </div>

                        {/* Metadata Expanded Card */}
                        {isMetaExpanded && (
                          <div className="text-[13px] p-2 bg-theme-btn-bg/20 border border-theme-border-sec rounded-xl flex flex-col gap-1 text-theme-text-sec animate-fade-in font-sans">
                            <div className="flex justify-between"><span className="text-theme-text-muted">Dataset:</span> <span className="font-medium">{layer.dataset}</span></div>
                            <div className="flex justify-between"><span className="text-theme-text-muted">Type:</span> <span className="font-mono">{layer.type.toUpperCase()} ({layer.renderer})</span></div>
                            <div className="flex justify-between"><span className="text-theme-text-muted">Resolution:</span> <span>30 arc-seconds (~1km)</span></div>
                            <div className="flex justify-between"><span className="text-theme-text-muted">Coverage:</span> <span>Global (study areas)</span></div>
                            <div className="flex justify-between"><span className="text-theme-text-muted">Attribution:</span> <span className="italic text-right">FAO / IIASA / ISRIC</span></div>
                            <div className="flex justify-between"><span className="text-theme-text-muted">Last Updated:</span> <span>2024</span></div>
                          </div>
                        )}

                        {/* Opacity and Legends */}
                        {layer.visible && (
                          <div className="flex flex-col gap-2.5 pt-2 border-t border-theme-border-sec animate-fade-in">
                            {/* Opacity Control */}
                            <div className="flex flex-col gap-1.5 text-[12px] text-theme-text-sec">
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex items-center gap-1 text-[13px] font-medium text-theme-text-muted uppercase tracking-wider">
                                  <Sliders className="w-3.5 h-3.5 text-stone-900 dark:text-teal-400 stroke-[2]" />
                                  <span>Opacity: {Math.round(layer.opacity * 100)}%</span>
                                </div>
                                <input
                                  type="range"
                                  min="0"
                                  max="100"
                                  value={Math.round(layer.opacity * 100)}
                                  onChange={(e) => changeLayerOpacity(layer.id, parseInt(e.target.value, 10))}
                                  className="w-28 h-1.5 bg-theme-btn-bg rounded-lg appearance-none cursor-pointer accent-blue-600 dark:accent-teal-400"
                                />
                              </div>

                              {/* Quick Opacity Presets */}
                              <div className="flex items-center justify-end gap-1">
                                {[25, 50, 75, 100].map((preset) => (
                                  <button
                                    key={preset}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      changeLayerOpacity(layer.id, preset)
                                    }}
                                    className={`px-1.5 py-0.5 rounded text-[11px] font-bold font-mono transition-colors cursor-pointer ${
                                      Math.round(layer.opacity * 100) === preset
                                        ? 'bg-stone-900 text-white dark:bg-teal-500/25 dark:text-teal-300'
                                        : 'bg-theme-btn-bg text-theme-text-muted hover:text-theme-text'
                                    }`}
                                  >
                                    {preset}%
                                  </button>
                                ))}
                              </div>
                            </div>

                            {/* Legend Display */}
                            {layer.legend && (
                              <div className="flex flex-col gap-1.5 mt-0.5">
                                <div className="text-[13px] font-bold text-theme-text-sec flex justify-between items-center">
                                  <span>{layer.legend.title}</span>
                                  {layer.legend.unit && <span className="text-theme-text-muted font-mono text-[12px]">({layer.legend.unit})</span>}
                                </div>
                                <div
                                  style={{
                                    background: `linear-gradient(to right, ${layer.legend.colors.join(', ')})`
                                  }}
                                  className="h-2 w-full rounded-full border border-black/10 dark:border-white/10 shadow-inner"
                                />
                                <div className="flex justify-between text-[12px] font-mono text-theme-text-muted font-bold">
                                  {layer.legend.labels.map((label: string, idx: number) => (
                                    <span key={idx}>{label}</span>
                                  ))}
                                </div>

                                {/* Dynamic Color Palette Presets */}
                                <div className="flex items-center justify-between gap-1 pt-1 mt-1 border-t border-theme-border/30">
                                  <span className="text-[11px] font-bold text-theme-text-muted uppercase">Palette:</span>
                                  <div className="flex items-center gap-1 flex-wrap justify-end">
                                    {Object.keys(PALETTE_PRESETS).map((pName) => (
                                      <button
                                        key={pName}
                                        onClick={(e) => changePalettePreset(layer.id, pName, e)}
                                        className="px-1.5 py-0.5 rounded text-[10px] font-bold font-mono transition-colors bg-theme-btn-bg text-theme-text-muted hover:text-theme-text hover:bg-theme-border/40 cursor-pointer"
                                      >
                                        {pName}
                                      </button>
                                    ))}
                                  </div>
                                </div>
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
    </div>
  )
})
LayerLegendPanel.displayName = 'LayerLegendPanel'
