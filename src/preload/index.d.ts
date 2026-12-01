import type { tundraApi } from './index'

declare global {
  interface Window {
    tundra: typeof tundraApi
  }
}
