/** Page de résultats renvoyée par l'API Spotify. */
export interface SpotifyPage<T> {
  items: (T | null)[];
  next: string | null;
  total: number;
}

export interface SpotifyImage {
  url: string;
  width: number | null;
  height: number | null;
}

export interface SpotifyUser {
  id: string;
}

export interface SpotifyPlaylist {
  id: string;
  name: string;
  owner: SpotifyUser;
  images: SpotifyImage[] | null;
}

export interface SpotifyTrack {
  /** null pour les fichiers locaux. */
  id: string | null;
  name: string;
  artists?: { name: string }[];
  album?: { images?: SpotifyImage[] };
  external_urls?: { spotify?: string };
}

export interface SpotifySavedTrack {
  track: SpotifyTrack | null;
}

export interface SpotifyPlaylistItem {
  item?: SpotifyTrack | null;
  /** Ancien nom de `item`, déprécié par Spotify en 2026. */
  track?: SpotifyTrack | null;
}

/** État de lecture de l'utilisateur, tous appareils confondus (Spotify Connect). */
export interface SpotifyPlaybackState {
  is_playing: boolean;
  device: { id: string | null; name: string; is_restricted: boolean } | null;
}

/** Playlist telle qu'affichée dans l'application. */
export interface Playlist {
  id: string;
  name: string;
  image: string;
}

/** Ensemble de playlists à afficher d'un clic, dans l'ordre des colonnes. */
export interface PlaylistGroup {
  name: string;
  ids: string[];
  collapsed?: boolean;
}

/** Titre liké tel qu'affiché dans l'application. */
export interface Track {
  /** Vide si le titre n'est pas modifiable (fichier local ou titre retiré). */
  id: string;
  name: string;
  artist: string;
  albumImage: string;
  songUrl: string;
}

/**
 * Choisit la plus petite image d'au moins `minWidth` pixels, pour ne pas
 * télécharger une pochette de 640px affichée en 50px.
 */
export function pickImage(images: SpotifyImage[] | null | undefined, minWidth = 64): string {
  if (!images?.length) return '';
  const candidates = images
    .filter((image) => (image.width ?? 0) >= minWidth)
    .sort((a, b) => a.width! - b.width!);
  return (candidates[0] ?? images[0]).url;
}
