/** Clearing the UI must also end playback and release its source/network work. */
export function unloadPlayer(audio: HTMLAudioElement): void {
  audio.pause()
  audio.removeAttribute('src')
  delete audio.dataset.trackId
  audio.load()
}

export function boundedSeek(time: number, duration: number): number {
  return Number.isFinite(time) ? Math.max(0, Math.min(time, Number.isFinite(duration) ? Math.max(0, duration) : 0)) : 0
}
