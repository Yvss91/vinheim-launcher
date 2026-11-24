import { DesktopPlatformApiClient, MockPlatformApiClient, type PlatformApiClient } from './PlatformApiClient'

// Panel reel par defaut. Mock seulement en dev (npm run dev) avec VITE_API_MODE=mock dans .env : jamais dans un build.
export const usingMock = import.meta.env.DEV && import.meta.env.VITE_API_MODE === 'mock'

export const platformApi: PlatformApiClient = usingMock ? new MockPlatformApiClient() : new DesktopPlatformApiClient(window.vinheim.account)
