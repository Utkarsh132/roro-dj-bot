/** Keyboard/viewport changes resize the bounded message area, not the draft. */
export function installWorkspaceViewport(): () => void {
  const viewport = window.visualViewport;
  const update = () => document.documentElement.style.setProperty('--workspace-viewport-height', `${Math.round(viewport?.height ?? window.innerHeight)}px`);
  const message = (event: MessageEvent) => {
    if (window.parent === window || event.source !== window.parent || event.origin !== window.location.origin
      || event.data?.type !== 'roro:viewport') return;
    const height = event.data.height;
    if (typeof height !== 'number' || !Number.isFinite(height) || height < 160 || height > 2400) return;
    document.documentElement.style.setProperty('--workspace-viewport-height', `${Math.round(height)}px`);
  };
  window.addEventListener('resize', update);
  viewport?.addEventListener('resize', update);
  window.addEventListener('message', message);
  update();
  return () => {
    window.removeEventListener('resize', update);
    viewport?.removeEventListener('resize', update);
    window.removeEventListener('message', message);
  };
}
