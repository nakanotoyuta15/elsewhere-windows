export type DesktopNetworkRequest = {
  id: string
  url: string
  method: string
  headers: [string, string][]
  redirect?: RequestRedirect
  body?: ArrayBuffer
}
export type DesktopNetworkEvent = { id: string } & (
  | { type: 'data'; bytes: ArrayBuffer }
  | { type: 'end' }
  | { type: 'error'; message: string }
)
export type DesktopBridge = {
  platform: string
  version: string
  readSecret(key: string): string | null
  writeSecret(key: string, value: string | null): boolean
  secretStatus(): { available: boolean; error: string; backend: string }
  openRequest(request: DesktopNetworkRequest): Promise<{ status: number; statusText: string; headers: [string, string][]; url: string; redirected?: boolean }>
  pullRequest(id: string): void
  cancelRequest(id: string): void
  onNetworkEvent(listener: (event: DesktopNetworkEvent) => void): () => void
  openExternal(url: string): Promise<void>
  openDataFolder(): Promise<void>
  setTheme(theme: 'light' | 'dark' | 'system'): void
  setLocale(locale: string): void
  onFullscreenChange(listener: (fullscreen: boolean) => void): () => void
  minimize(): void
  maximize(): void
  close(): void
  onAction(listener: (action: string) => void): () => void
}
declare global {
  interface Window { ElsewhereDesktop?: DesktopBridge }
}
export const desktop = typeof window === 'undefined' ? undefined : window.ElsewhereDesktop
