/// <reference types="vite/client" />

declare const __APP_VERSION__: string
declare const __DEV_PROXY_CONFIG__: unknown

interface ImportMetaEnv {
  readonly VITE_DEFAULT_API_URL?: string
  readonly VITE_DEFAULT_API_KEY?: string
  readonly VITE_DEFAULT_MODEL?: string
  readonly VITE_DEFAULT_API_MODE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
