/** Keyboard/viewport changes resize this workspace without changing the page. */
export function installWorkspaceViewport(element: HTMLElement): () => void {
  const viewport = window.visualViewport;
  const update = () => element.style.setProperty('--workspace-viewport-height', `${Math.round(viewport?.height ?? window.innerHeight)}px`);
  window.addEventListener('resize', update);
  viewport?.addEventListener('resize', update);
  update();
  return () => {
    window.removeEventListener('resize', update);
    viewport?.removeEventListener('resize', update);
    element.style.removeProperty('--workspace-viewport-height');
  };
}
