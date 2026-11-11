import { useEffect, useRef, useState } from 'react';

export function scheduleVisualFrames(active: boolean, playing: boolean, invalidate: () => void, fps = 30): () => void {
  let id: number | undefined;
  const schedule = () => {
    if (id !== undefined) window.clearInterval(id);
    id = undefined;
    if (!active || document.hidden) return;
    invalidate();
    if (playing) id = window.setInterval(invalidate, 1000 / fps);
  };
  schedule();
  document.addEventListener('visibilitychange', schedule);
  return () => {
    if (id !== undefined) window.clearInterval(id);
    document.removeEventListener('visibilitychange', schedule);
  };
}

/** Decorative scenes suspend offscreen, behind another tab, or in reduced motion. */
export function useVisualActivity(visible: boolean) {
  const element = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  useEffect(() => {
    const target = element.current;
    if (!target) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let intersecting = false;
    const update = () => setActive(visible && intersecting && !document.hidden && !reduced.matches);
    const observer = new IntersectionObserver(entries => {
      intersecting = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0);
      update();
    });
    observer.observe(target);
    document.addEventListener('visibilitychange', update);
    reduced.addEventListener('change', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      reduced.removeEventListener('change', update);
    };
  }, [visible]);
  return { element, active: visible && active };
}
