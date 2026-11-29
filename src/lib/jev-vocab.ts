/**
 * Fixed vocabularies Jev picks from. Code and the VynlSpot app rely on these
 * exact strings (stable colours, filters), so add entries rather than rename them.
 */

/** Broad genre families: the Analytics donut, mood-playlist pools, DJ filters. */
export const GENRE_FAMILIES = [
  "Hip-Hop & R&B",
  "Pop",
  "Rock",
  "Metal",
  "Electronic & Dance",
  "Jazz & Blues",
  "Soul & Funk",
  "Classical",
  "Soundtrack & Score",
  "Country & Folk",
  "Latin",
  "Reggae & Afro",
  "Ambient & Chill",
  "World",
  "Other",
] as const;
export type GenreFamily = (typeof GENRE_FAMILIES)[number];

/** Refined genre for track_audio_features.genre_refined (one per track, or "unknown"). */
export const REFINED_GENRES = [
  "Hip-Hop", "Trap", "R&B", "Neo-Soul", "Pop", "Dance-Pop", "Indie Pop", "K-Pop",
  "Rock", "Classic Rock", "Indie Rock", "Alternative", "Punk", "Hard Rock", "Metal",
  "House", "Deep House", "Techno", "Trance", "Drum & Bass", "Dubstep", "EDM", "Disco", "Synthwave",
  "Jazz", "Blues", "Soul", "Funk", "Gospel",
  "Classical", "Film Score", "Musical",
  "Country", "Folk", "Singer-Songwriter",
  "Latin", "Reggaeton", "Reggae", "Afrobeats",
  "Ambient", "Lo-Fi", "Chill-Out",
  "World", "Schlager", "Children", "Spoken Word",
] as const;

export const MOODS = ["Calm", "Upbeat", "Euphoric", "Romantic", "Melancholic", "Dark", "Aggressive"] as const;
export type Mood = (typeof MOODS)[number];

export const BEATS = [
  "No beat",
  "Slow ballad",
  "Mid-tempo groove",
  "Four-on-the-floor",
  "Hip-hop and trap",
  "Breakbeat and drum & bass",
  "Rock and live drums",
] as const;
export type Beat = (typeof BEATS)[number];

/** Energy levels 1..5. Stored in track_audio_features.energy as (level - 1) / 4 (0.0 to 1.0). */
export const ENERGY_LEVELS = ["Very calm", "Calm", "Moderate", "Energetic", "Intense"] as const;

/** Yes/no style tags for track_audio_features.style_tags (JSON array). */
export const STYLE_TAGS = [
  "groovy", "uplifting", "dreamy", "dark", "aggressive", "romantic", "melancholic", "party",
  "workout", "chill", "focus", "acoustic", "instrumental", "vocal-heavy", "live-recording", "cover",
  "remix", "explicit", "nostalgic", "summer", "late-night", "driving",
] as const;
