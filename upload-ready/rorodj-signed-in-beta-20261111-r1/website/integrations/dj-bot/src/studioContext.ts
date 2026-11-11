import type { StudioContext } from "./types";
import type { StudioLive } from "./equalizer";

type StudioSnapshot = { opened: boolean; file: Pick<File, "name"> | null; live: StudioLive };

/** Freeze controls, not audio evidence. The full band chain is authoritative;
 * legacy gain/Q fields remain for older clients and stored conversation reads.
 */
export function snapshotStudioContext(studio: StudioSnapshot, bands: readonly number[]): StudioContext | null {
  if (!studio.opened && !studio.file) return null;
  const current = studio.live;
  const filters = current.bands?.length === 8 ? current.bands.map(band => ({ frequency_hz: band.frequencyHz, gain_db: band.gainDb, q: band.q, type: band.type }))
    : bands.map((frequency_hz, index) => ({ frequency_hz, gain_db: current.gains[index] ?? 0, q: 1.1, type: "peaking" as const }));
  const uniformQ = filters.every(band => band.q === filters[0].q) ? filters[0].q : undefined;
  return { filename: studio.file?.name ?? "", metrics: null,
    eq_db: Object.fromEntries(filters.map(band => [String(band.frequency_hz), band.gain_db])),
    eq_filter_type: "peaking", eq_q: uniformQ,
    eq_bands: filters, eq_bypassed: current.bypassed ?? false,
    output_gain_db: current.outputGainDb ?? 0, playback_volume: current.volume ?? .8,
    eq_sample_rate_hz: current.sampleRateHz,
    playing: current.playing, position_seconds: current.time,
  };
}
