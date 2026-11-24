import type { VinheimDesktopApi } from '../shared/contracts'

declare global { interface Window { vinheim: VinheimDesktopApi } }
export {}
