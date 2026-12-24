import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map, of, switchMap, timeout } from 'rxjs';
import {
  SpotifyPage,
  SpotifyPlaybackState,
  SpotifyPlaylist,
  SpotifyPlaylistItem,
  SpotifySavedTrack,
  SpotifyUser,
} from './spotify.models';

export const SPOTIFY_API_URL = 'https://api.spotify.com/v1';

/** Nombre de titres likés par page (maximum autorisé par Spotify). */
export const LIKED_TRACKS_PAGE_SIZE = 50;

/**
 * Au-delà, on considère que la lecture est injoignable : le navigateur n'autorise
 * l'ouverture d'une fenêtre que pendant quelques secondes après un clic.
 */
const PLAYBACK_TIMEOUT_MS = 2500;

/**
 * Appels à l'API Spotify. L'authentification est gérée par `spotifyInterceptor`.
 * `pageUrl` est l'URL `next` de la page précédente, ou null pour la première page.
 */
@Injectable({ providedIn: 'root' })
export class SpotifyService {
  private readonly http = inject(HttpClient);

  getUserProfile(): Observable<SpotifyUser> {
    return this.http.get<SpotifyUser>(`${SPOTIFY_API_URL}/me`);
  }

  getUserPlaylists(pageUrl: string | null): Observable<SpotifyPage<SpotifyPlaylist>> {
    return this.http.get<SpotifyPage<SpotifyPlaylist>>(
      pageUrl ?? `${SPOTIFY_API_URL}/me/playlists?limit=50`
    );
  }

  /** `page` commence à 0 : les pages peuvent être chargées dans n'importe quel ordre. */
  getUserLikedTracks(page: number): Observable<SpotifyPage<SpotifySavedTrack>> {
    const offset = page * LIKED_TRACKS_PAGE_SIZE;
    return this.http.get<SpotifyPage<SpotifySavedTrack>>(
      `${SPOTIFY_API_URL}/me/tracks?limit=${LIKED_TRACKS_PAGE_SIZE}&offset=${offset}`
    );
  }

  getPlaylistItems(playlistId: string, pageUrl: string | null): Observable<SpotifyPage<SpotifyPlaylistItem>> {
    return this.http.get<SpotifyPage<SpotifyPlaylistItem>>(
      pageUrl ?? `${this.playlistItemsUrl(playlistId)}?limit=100`
    );
  }

  addTrackToPlaylist(playlistId: string, trackId: string): Observable<unknown> {
    return this.http.post(this.playlistItemsUrl(playlistId), {
      uris: [`spotify:track:${trackId}`],
    });
  }

  removeTrackFromPlaylist(playlistId: string, trackId: string): Observable<unknown> {
    return this.http.delete(this.playlistItemsUrl(playlistId), {
      body: { items: [{ uri: `spotify:track:${trackId}` }] },
    });
  }

  /**
   * Lance le titre sur l'appareil où Spotify est en cours de lecture (téléphone,
   * enceinte…). Renvoie le nom de l'appareil, ou null si aucune lecture n'est en cours.
   * Spotify réserve cette fonction aux comptes Premium.
   */
  playOnActiveDevice(trackId: string): Observable<string | null> {
    // La réponse est vide (204) quand aucun appareil n'est actif.
    return this.http.get<SpotifyPlaybackState | null>(`${SPOTIFY_API_URL}/me/player`).pipe(
      timeout(PLAYBACK_TIMEOUT_MS),
      switchMap((state) => {
        const device = state?.device;
        if (!state?.is_playing || !device || device.is_restricted) return of(null);
        return this.http
          .put(
            `${SPOTIFY_API_URL}/me/player/play`,
            { uris: [`spotify:track:${trackId}`] },
            { params: device.id ? { device_id: device.id } : {}, responseType: 'text' }
          )
          .pipe(map(() => device.name));
      })
    );
  }

  private playlistItemsUrl(playlistId: string): string {
    return `${SPOTIFY_API_URL}/playlists/${playlistId}/items`;
  }
}
