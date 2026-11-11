'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react'
import { boundedSeek, unloadPlayer } from '@/lib/player-media'

/**
 * Global audio player state.
 *
 * The player lives above the router in the root layout, so a single
 * <audio> element survives every navigation. Route changes must never
 * re-mount it — that is what would restart the track — so nothing here
 * depends on the current pathname, and the element is created once.
 */

export interface PlayerTrack {
  id: string
  slug: string
  title: string
  producerHandle: string
  producerName: string
  artworkUrl: string | null
  previewUrl: string
  durationSeconds: number | null
  /** Precomputed at upload; the player never derives peaks from audio. */
  waveformPeaks: number[] | null
  fromPriceMinor: number | null
  currency: string
}

interface PlayerState {
  queue: PlayerTrack[]
  index: number
  isPlaying: boolean
  /** Reflects the element, not intent — updated from timeupdate events. */
  currentTime: number
  duration: number
  volume: number
  isMuted: boolean
  isLoading: boolean
  error: string | null
  /** Seconds of genuine playback, used to decide play-event eligibility. */
  listenedSeconds: number
  playReported: boolean
}

type PlayerAction =
  | { type: 'PLAY_TRACK'; track: PlayerTrack; queue?: PlayerTrack[] }
  | { type: 'PLAY_QUEUE'; queue: PlayerTrack[]; index: number }
  | { type: 'TOGGLE' }
  | { type: 'SET_PLAYING'; isPlaying: boolean }
  | { type: 'NEXT' }
  | { type: 'PREVIOUS' }
  | { type: 'SEEK'; time: number }
  | { type: 'TIME_UPDATE'; currentTime: number; delta: number }
  | { type: 'DURATION'; duration: number }
  | { type: 'SET_VOLUME'; volume: number }
  | { type: 'TOGGLE_MUTE' }
  | { type: 'LOADING'; isLoading: boolean }
  | { type: 'ERROR'; error: string | null }
  | { type: 'PLAY_REPORTED' }
  | { type: 'ENQUEUE'; tracks: PlayerTrack[] }
  | { type: 'REMOVE_FROM_QUEUE'; id: string }
  | { type: 'CLEAR' }

const initialState: PlayerState = {
  queue: [],
  index: -1,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 0.8,
  isMuted: false,
  isLoading: false,
  error: null,
  listenedSeconds: 0,
  playReported: false,
}

/** Reset per-track counters whenever the active track changes. */
function switchTo(state: PlayerState, index: number): PlayerState {
  return {
    ...state,
    index,
    currentTime: 0,
    duration: 0,
    listenedSeconds: 0,
    playReported: false,
    isPlaying: true,
    isLoading: true,
    error: null,
  }
}

function reducer(state: PlayerState, action: PlayerAction): PlayerState {
  switch (action.type) {
    case 'PLAY_TRACK': {
      const queue = action.queue ?? state.queue
      const existing = queue.findIndex((t) => t.id === action.track.id)
      if (existing >= 0) {
        // Re-selecting the track that is already playing toggles rather than
        // restarting it — that is what a play button means. The queue is still
        // refreshed, because callers pass the list the listener is looking at
        // as context; treating a supplied queue as "a different request" is
        // what previously made the card button unable to pause at all.
        if (existing === state.index && state.queue[state.index]?.id === action.track.id) {
          return { ...state, queue, isPlaying: !state.isPlaying }
        }
        return switchTo({ ...state, queue }, existing)
      }
      const nextQueue = [...queue, action.track]
      return switchTo({ ...state, queue: nextQueue }, nextQueue.length - 1)
    }

    case 'PLAY_QUEUE':
      if (action.queue.length === 0) return state
      return switchTo({ ...state, queue: action.queue }, Math.max(0, Math.min(action.index, action.queue.length - 1)))

    case 'TOGGLE':
      if (state.index < 0) return state
      return { ...state, isPlaying: !state.isPlaying }

    case 'SET_PLAYING':
      return { ...state, isPlaying: action.isPlaying }

    case 'NEXT': {
      if (state.index < 0) return state
      const next = state.index + 1
      // Stop at the end rather than looping — looping would inflate plays.
      if (next >= state.queue.length) return { ...state, isPlaying: false }
      return switchTo(state, next)
    }

    case 'PREVIOUS': {
      if (state.index < 0) return state
      // Restart the track first, like every music player, and only step back
      // when already near the beginning.
      if (state.currentTime > 3) return { ...state, currentTime: 0 }
      const previous = state.index - 1
      if (previous < 0) return { ...state, currentTime: 0 }
      return switchTo(state, previous)
    }

    case 'SEEK':
      return { ...state, currentTime: Math.max(0, action.time) }

    case 'TIME_UPDATE':
      return {
        ...state,
        currentTime: action.currentTime,
        // Only forward, real-time progress counts toward eligibility, so
        // scrubbing to the end cannot manufacture a play.
        listenedSeconds:
          action.delta > 0 && action.delta < 2
            ? state.listenedSeconds + action.delta
            : state.listenedSeconds,
      }

    case 'DURATION':
      return { ...state, duration: action.duration, isLoading: false }

    case 'SET_VOLUME':
      return { ...state, volume: Math.min(1, Math.max(0, action.volume)), isMuted: false }

    case 'TOGGLE_MUTE':
      return { ...state, isMuted: !state.isMuted }

    case 'LOADING':
      return { ...state, isLoading: action.isLoading }

    case 'ERROR':
      return { ...state, error: action.error, isLoading: false, isPlaying: false }

    case 'PLAY_REPORTED':
      return { ...state, playReported: true }

    case 'ENQUEUE': {
      const existing = new Set(state.queue.map((t) => t.id))
      const additions = action.tracks.filter((t) => !existing.has(t.id))
      return { ...state, queue: [...state.queue, ...additions] }
    }

    case 'REMOVE_FROM_QUEUE': {
      const removeIndex = state.queue.findIndex((t) => t.id === action.id)
      if (removeIndex < 0) return state
      const queue = state.queue.filter((t) => t.id !== action.id)
      if (removeIndex === state.index) {
        return queue.length === 0
          ? { ...initialState, volume: state.volume }
          : switchTo({ ...state, queue }, Math.min(removeIndex, queue.length - 1))
      }
      return {
        ...state,
        queue,
        index: removeIndex < state.index ? state.index - 1 : state.index,
      }
    }

    case 'CLEAR':
      return { ...initialState, volume: state.volume }

    default:
      return state
  }
}

interface PlayerContextValue extends PlayerState {
  current: PlayerTrack | null
  playTrack: (track: PlayerTrack, queue?: PlayerTrack[]) => void
  playQueue: (queue: PlayerTrack[], index?: number) => void
  toggle: () => void
  next: () => void
  previous: () => void
  seek: (time: number) => void
  setVolume: (volume: number) => void
  toggleMute: () => void
  enqueue: (tracks: PlayerTrack[]) => void
  removeFromQueue: (id: string) => void
  clear: () => void
  audioRef: React.RefObject<HTMLAudioElement | null>
}

const PlayerContext = createContext<PlayerContextValue | null>(null)

const VOLUME_STORAGE_KEY = 'roro.player.volume'

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const lastTimeRef = useRef(0)

  const current = state.index >= 0 ? (state.queue[state.index] ?? null) : null

  // Restore the listener's volume once on mount.
  useEffect(() => {
    const stored = window.localStorage.getItem(VOLUME_STORAGE_KEY)
    if (stored !== null) {
      const volume = Number.parseFloat(stored)
      if (Number.isFinite(volume)) dispatch({ type: 'SET_VOLUME', volume })
    }
  }, [])

  useEffect(() => {
    window.localStorage.setItem(VOLUME_STORAGE_KEY, String(state.volume))
  }, [state.volume])

  // Load a new source only when the track actually changes. Re-running this on
  // every render or route change is what would restart playback.
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    if (!current) { unloadPlayer(audio); lastTimeRef.current = 0; return }
    if (audio.dataset.trackId === current.id) return

    audio.dataset.trackId = current.id
    audio.src = current.previewUrl
    lastTimeRef.current = 0
    audio.load()
  }, [current])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio || !current) return

    if (state.isPlaying) {
      const trackId = current.id
      audio.play().catch((error: unknown) => {
        // A cleared or replaced track may reject its old play promise later.
        if (audio.dataset.trackId !== trackId || (error instanceof Error && error.name === 'AbortError')) return
        // Autoplay policies reject play() until the user interacts; surface it
        // rather than leaving a play button that silently does nothing.
        dispatch({
          type: 'ERROR',
          error: error instanceof Error && error.name === 'NotAllowedError'
            ? 'Press play to start audio.'
            : 'This track could not be played.',
        })
      })
    } else {
      audio.pause()
    }
  }, [state.isPlaying, current])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    audio.volume = state.isMuted ? 0 : state.volume
  }, [state.volume, state.isMuted])

  const playTrack = useCallback((track: PlayerTrack, queue?: PlayerTrack[]) => {
    dispatch({ type: 'PLAY_TRACK', track, queue })
  }, [])

  const playQueue = useCallback((queue: PlayerTrack[], index = 0) => {
    dispatch({ type: 'PLAY_QUEUE', queue, index })
  }, [])

  const seek = useCallback((time: number) => {
    const audio = audioRef.current
    const target = boundedSeek(time, state.duration || current?.durationSeconds || 0)
    if (audio) {
      audio.currentTime = target
      lastTimeRef.current = target
    }
    dispatch({ type: 'SEEK', time: target })
  }, [state.duration, current])

  const clear = useCallback(() => {
    if (audioRef.current) unloadPlayer(audioRef.current)
    lastTimeRef.current = 0
    dispatch({ type: 'CLEAR' })
  }, [])

  const value = useMemo<PlayerContextValue>(
    () => ({
      ...state,
      current,
      playTrack,
      playQueue,
      toggle: () => dispatch({ type: 'TOGGLE' }),
      next: () => dispatch({ type: 'NEXT' }),
      previous: () => dispatch({ type: 'PREVIOUS' }),
      seek,
      setVolume: (volume: number) => dispatch({ type: 'SET_VOLUME', volume }),
      toggleMute: () => dispatch({ type: 'TOGGLE_MUTE' }),
      enqueue: (tracks: PlayerTrack[]) => dispatch({ type: 'ENQUEUE', tracks }),
      removeFromQueue: (id: string) => dispatch({ type: 'REMOVE_FROM_QUEUE', id }),
      clear,
      audioRef,
    }),
    [state, current, playTrack, playQueue, seek, clear],
  )

  return (
    <PlayerContext.Provider value={value}>
      {children}
      <audio
        ref={audioRef}
        preload="metadata"
        onLoadedMetadata={(event) =>
          dispatch({ type: 'DURATION', duration: event.currentTarget.duration })
        }
        onTimeUpdate={(event) => {
          const time = event.currentTarget.currentTime
          const delta = time - lastTimeRef.current
          lastTimeRef.current = time
          dispatch({ type: 'TIME_UPDATE', currentTime: time, delta })
        }}
        onWaiting={() => dispatch({ type: 'LOADING', isLoading: true })}
        onPlaying={() => dispatch({ type: 'LOADING', isLoading: false })}
        onEnded={() => dispatch({ type: 'NEXT' })}
        onError={() => { if (audioRef.current?.dataset.trackId) dispatch({ type: 'ERROR', error: 'This track could not be played.' }) }}
      />
    </PlayerContext.Provider>
  )
}

export function usePlayer(): PlayerContextValue {
  const context = useContext(PlayerContext)
  if (!context) throw new Error('usePlayer must be used inside <PlayerProvider>')
  return context
}

/** Reducer is exported so play/queue behaviour can be unit-tested directly. */
export { reducer as playerReducer, initialState as playerInitialState }
export type { PlayerState, PlayerAction }
