// free signals: https://194-242-56-10.sslip.io/m/gh
import type { TbApi } from '@shared/ipc'

declare global {
  interface Window {
    tb: TbApi
  }
}

export {}
