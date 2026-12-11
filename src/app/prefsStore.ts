import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type InspectorTabId = 'params' | 'post' | 'versions' | 'export'

export interface PrefsState {
  navCollapsed: boolean
  inspectorTab: InspectorTabId
  trayExpanded: boolean
  setNavCollapsed: (collapsed: boolean) => void
  toggleNavCollapsed: () => void
  setInspectorTab: (tab: InspectorTabId) => void
  setTrayExpanded: (expanded: boolean) => void
  toggleTrayExpanded: () => void
}

/**
 * Pure client UI layout preferences persisted in localStorage.
 * Never stores routing, active game, active workshop, or selected asset IDs (those live in the URL).
 */
export const usePrefsStore = create<PrefsState>()(
  persist(
    (set) => ({
      navCollapsed: false,
      inspectorTab: 'params',
      trayExpanded: false,
      setNavCollapsed: (navCollapsed) => set({ navCollapsed }),
      toggleNavCollapsed: () => set((state) => ({ navCollapsed: !state.navCollapsed })),
      setInspectorTab: (inspectorTab) => set({ inspectorTab }),
      setTrayExpanded: (trayExpanded) => set({ trayExpanded }),
      toggleTrayExpanded: () => set((state) => ({ trayExpanded: !state.trayExpanded })),
    }),
    {
      name: 'pixelforge_ui_prefs_v1',
      partialize: (state) => ({
        navCollapsed: state.navCollapsed,
        inspectorTab: state.inspectorTab,
        trayExpanded: state.trayExpanded,
      }),
    }
  )
)
