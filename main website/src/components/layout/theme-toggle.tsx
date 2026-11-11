'use client'

// Retain these exports for previously loaded page modules during a rolling
// client refresh. The root layout and CSS now provide the only, dark palette.
// This compatibility component renders no controls and reads no preferences.
export const THEME_INIT_SCRIPT = ''

export function ThemeToggle() {
  return null
}
