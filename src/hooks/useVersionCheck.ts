import { useMemo } from 'react'

export interface LatestRelease {
  tag: string
  url: string
}

export function useVersionCheck() {
  return useMemo(() => ({
    hasUpdate: false,
    latestRelease: null as LatestRelease | null,
    dismiss: () => {},
  }), [])
}
