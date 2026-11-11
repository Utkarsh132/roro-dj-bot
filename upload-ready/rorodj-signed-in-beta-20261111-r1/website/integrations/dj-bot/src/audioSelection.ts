const extensions = /\.(wav|flac|ogg|mp3|m4a|aac)$/i;
export function audioSelectionError(file: Pick<File, "name" | "size">): string | null {
  if (file.size === 0) return "Choose a nonempty audio file.";
  if (file.size > 10 * 1024 * 1024) return "Choose an audio file of 10 MiB or less.";
  if (!extensions.test(file.name)) return "Analysis supports WAV, FLAC, OGG, MP3 and audio-only M4A/AAC. Convert video to WAV first.";
  return null;
}
