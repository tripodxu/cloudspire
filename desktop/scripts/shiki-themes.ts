// react-shiki's default light/dark pair, lazily loaded like Shiki's full registry.
export const bundledThemesInfo = [
  { id: 'github-light', displayName: 'GitHub Light', type: 'light', import: () => import('@shikijs/themes/github-light') },
  { id: 'github-dark', displayName: 'GitHub Dark', type: 'dark', import: () => import('@shikijs/themes/github-dark') },
]

export const bundledThemes = Object.fromEntries(bundledThemesInfo.map(theme => [theme.id, theme.import]))
