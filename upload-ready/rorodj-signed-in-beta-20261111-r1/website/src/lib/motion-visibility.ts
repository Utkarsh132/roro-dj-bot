/** Decorative motion follows visibility and the visitor's motion preference.
 * No timers or database work are used; callers own and stop their animation.
 */
export function observeMotionVisibility(
  element: Element,
  changed: (active: boolean) => void,
  { minWidth = 0 }: { minWidth?: number } = {},
): () => void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const width = minWidth ? window.matchMedia(`(min-width: ${minWidth}px)`) : null
  const rect = element.getBoundingClientRect()
  let intersecting = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight
  let previous: boolean | undefined
  const update = () => {
    const active = intersecting && !document.hidden && !reduced.matches && (!width || width.matches)
    if (active !== previous) { previous = active; changed(active) }
  }
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    intersecting = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0)
    update()
  })
  observer?.observe(element)
  document.addEventListener('visibilitychange', update)
  reduced.addEventListener('change', update)
  width?.addEventListener('change', update)
  update()
  return () => {
    observer?.disconnect()
    document.removeEventListener('visibilitychange', update)
    reduced.removeEventListener('change', update)
    width?.removeEventListener('change', update)
    if (previous) changed(false)
  }
}
