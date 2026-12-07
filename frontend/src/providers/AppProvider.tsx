import React from 'react'
import { ThemeProvider } from './ThemeProvider'
import { ConfigurationProvider } from './ConfigurationProvider'
import { PluginProvider } from './PluginProvider'
import { RouterProvider } from '../routes'

export const AppProvider: React.FC = () => {
  return (
    <ConfigurationProvider>
      <ThemeProvider>
        <PluginProvider>
          <RouterProvider />
        </PluginProvider>
      </ThemeProvider>
    </ConfigurationProvider>
  )
}
