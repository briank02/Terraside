/// <reference types="vite/client" />

interface TerrasideApi {
  selectFolder: () => Promise<FolderScanResult | null>
  restoreFolder: (path: string | null) => Promise<(FolderScanResult & { history: string[] }) | null>
  readFolder: (path: string) => Promise<FolderScanResult | null>
  getImages: (path: string) => Promise<string[]>
  getCover: (path: string) => Promise<string | null>
  readLegacyPreferences: () => Promise<Array<[string, string]> | null>
  minimize: () => void
  isMaximized: () => Promise<boolean>
  toggleMaximize: () => void
  close: () => void
  onWindowStateChange: (func: (isMaximized: boolean) => void) => () => void
}

interface FolderScanResult {
  path: string
  subfolders: Array<{ name: string }>
}

interface Window {
  api: TerrasideApi
}
