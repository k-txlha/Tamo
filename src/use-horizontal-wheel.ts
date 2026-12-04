import { useEffect } from 'react'

export function useHorizontalWheel(ref: React.RefObject<HTMLElement | null>, enabled: boolean, scrollAtBoundary = false): void {
  useEffect(() => {
    const element = ref.current
    if (!element || !enabled) return
    const wheel = (event: WheelEvent): void => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || element.scrollWidth <= element.clientWidth) return
      let target = event.target instanceof Element ? event.target : null
      while (target && target !== element) {
        const overflowY = getComputedStyle(target).overflowY
        if ((overflowY === 'auto' || overflowY === 'scroll') && target.scrollHeight > target.clientHeight) {
          const canScroll = event.deltaY < 0 ? target.scrollTop > 0
            : target.scrollTop < target.scrollHeight - target.clientHeight - 1
          if (!scrollAtBoundary || canScroll) return
        }
        target = target.parentElement
      }
      event.preventDefault()
      element.scrollBy({ left: event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? element.clientWidth : 1) })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [ref, enabled, scrollAtBoundary])
}
