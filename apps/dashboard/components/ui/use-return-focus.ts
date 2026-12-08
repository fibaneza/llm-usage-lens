"use client"

import * as React from "react"

type FocusHandler = (event: Event) => void

// Design System - Accessibility audit (T-P5A2, T-P5A7), WCAG 2.4.3: a dialog
// mounted by state has no Trigger, so Radix returns focus to <body>. Remember
// the focused element at open and give focus back on close, unless the
// caller's own onCloseAutoFocus already took control (preventDefault).
export function useReturnFocus(
  onOpenAutoFocus?: FocusHandler,
  onCloseAutoFocus?: FocusHandler
) {
  const opener = React.useRef<HTMLElement | null>(null)

  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement
      opener.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus(event: Event) {
      onCloseAutoFocus?.(event)
      if (event.defaultPrevented) return
      const target = opener.current
      opener.current = null
      if (target?.isConnected) {
        event.preventDefault()
        target.focus()
      }
    },
  }
}
