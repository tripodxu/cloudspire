// Bun embeds these resources as UTF-8 strings via import attributes in
// extremeWeatherFiles.ts. The bundle tests verify the referenced files.
declare module '*.md' {
  const source: string
  export default source
}

declare module '*.py' {
  const source: string
  export default source
}
