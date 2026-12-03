export type Page = "home" | "dashboard" | "lobby" | "editor" | "events" | "login" | "signup" | "cloud" | "pricing" | "docs" | "studio"
export type Theme = "light" | "dark"

export type Go = (p: Page) => void

export interface PageProps {
  theme: Theme
  toggle: () => void
  go: Go
}

export const repositoryUrl = "https://github.com/pazti/Rizz-Base"
export const microsoftStoreUrl = "https://apps.microsoft.com/detail/9NQ8QR91VZ52"
