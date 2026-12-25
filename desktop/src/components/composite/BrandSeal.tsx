import { cx } from '@/lib/cx'

const sizes = {
  sm: 'h-6 w-7',
  md: 'h-8 w-9',
  lg: 'h-[38px] w-[42px]',
  xl: 'h-20 w-[88px]',
}

export type BrandSealSize = keyof typeof sizes
export type BrandSealProps = {
  size?: BrandSealSize
  className?: string
}

/** Same peaks as the Windows shell icon. The accent follows the active theme. */
export function BrandSeal({ size = 'md', className }: BrandSealProps) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 40 36"
      className={cx('flex-shrink-0', sizes[size], className)} fill="var(--color-brand)">
      <path d="M1 28.5 15 5l6.2 10.3L12 31H2.5Q-.5 31 1 28.5" />
      <path d="M15 31 30.2 5.5Q31.3 3.7 33 5l6.2 9.2L29 31Z" />
      <path d="M15 31 24.8 14.4 30 22l-5.3 9Z" fill="var(--color-spire-facet)" />
    </svg>
  )
}
