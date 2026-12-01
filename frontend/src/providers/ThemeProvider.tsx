import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { logger } from '../utils/logger'

export type Theme = 'light' | 'dark' | 'high-contrast'

const STORAGE_KEY = 'gse_theme'
const VALID_THEMES: readonly Theme[] = ['light', 'dark', 'high-contrast']

interface ThemeContextType {
  theme: Theme
  setTheme: React.Dispatch<React.SetStateAction<Theme>>
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined)

function readInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && (VALID_THEMES as readonly string[]).includes(saved)) {
      return saved as Theme
    }
  } catch {
    // ignore storage errors
  }
  return 'light'
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<Theme>(readInitialTheme)

  useEffect(() => {
    const root = window.document.documentElement
    root.classList.remove('light', 'dark', 'high-contrast')

    if (theme === 'dark') {
      root.classList.add('dark')
    } else if (theme === 'high-contrast') {
      root.classList.add('dark', 'high-contrast')
    } else {
      root.classList.add('light')
    }

    try {
      localStorage.setItem(STORAGE_KEY, theme)
    } catch {
      // ignore storage errors
    }
    logger.info(`Theme applied: ${theme}`)
  }, [theme])

  const setTheme = useCallback<React.Dispatch<React.SetStateAction<Theme>>>((next) => {
    setThemeState((prev) => (typeof next === 'function' ? next(prev) : next))
  }, [])

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme])

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  )
}

export const useTheme = () => {
  const context = useContext(ThemeContext)
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider')
  }
  return context
}
