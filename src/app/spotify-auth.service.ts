import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../environments/environment';

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
}

const STORAGE = {
  accessToken: 'spotifyAccessToken',
  expiration: 'spotifyTokenExpiration',
  refreshToken: 'spotifyRefreshToken',
  verifier: 'pkce_verifier',
  state: 'spotifyAuthState',
  scopes: 'spotifyScopes',
} as const;

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const SPOTIFY_SCOPES = [
  'user-library-read',
  'playlist-read-private',
  'playlist-modify-private',
  'playlist-modify-public',
  'user-read-playback-state',
  'user-modify-playback-state',
].join(' ');

/** On renouvelle le token un peu avant son expiration réelle. */
const EXPIRATION_MARGIN_MS = 60_000;

/** Connexion Spotify (Authorization Code + PKCE) et cycle de vie des tokens. */
@Injectable({ providedIn: 'root' })
export class SpotifyAuthService {
  private readonly http = inject(HttpClient);
  private readonly clientId = '87bb22bf134444c3875899d2b9e20c7b';
  private refreshInFlight: Promise<string> | null = null;

  private readonly authenticated = signal(this.hasSession());
  readonly isAuthenticated = this.authenticated.asReadonly();

  /** Message à afficher sur l'écran de connexion, le cas échéant. */
  readonly authError = signal<string | null>(null);

  // --- CONNEXION ---

  async startLogin(): Promise<void> {
    const verifier = crypto.randomUUID() + crypto.randomUUID();
    const state = crypto.randomUUID();
    localStorage.setItem(STORAGE.verifier, verifier);
    localStorage.setItem(STORAGE.state, state);

    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: environment.redirectUri,
      scope: SPOTIFY_SCOPES,
      state,
      code_challenge: await this.createChallenge(verifier),
      code_challenge_method: 'S256',
    });
    this.redirect(`https://accounts.spotify.com/authorize?${params}`);
  }

  /** Échange le code reçu de Spotify contre des tokens. */
  async handleAuthorizationCode(code: string, state: string | null): Promise<void> {
    const verifier = localStorage.getItem(STORAGE.verifier);
    const expectedState = localStorage.getItem(STORAGE.state);
    localStorage.removeItem(STORAGE.verifier);
    localStorage.removeItem(STORAGE.state);

    if (!verifier || !expectedState || state !== expectedState) {
      throw new Error('Réponse de connexion Spotify invalide (state ou verifier PKCE)');
    }

    this.storeTokens(
      await this.requestTokens({
        grant_type: 'authorization_code',
        code,
        redirect_uri: environment.redirectUri,
        code_verifier: verifier,
      })
    );
    localStorage.setItem(STORAGE.scopes, SPOTIFY_SCOPES);
    this.authError.set(null);
    this.authenticated.set(true);
  }

  // --- TOKENS ---

  /** Renvoie un token valide, en le renouvelant si nécessaire. */
  async getValidAccessToken(): Promise<string> {
    return this.readValidAccessToken() ?? this.refreshAccessToken();
  }

  /** Renouvelle le token ; les appels simultanés partagent la même requête. */
  refreshAccessToken(): Promise<string> {
    this.refreshInFlight ??= this.doRefresh().finally(() => (this.refreshInFlight = null));
    return this.refreshInFlight;
  }

  /** Supprime les tokens et revient à l'écran de connexion. */
  endSession(message: string): void {
    localStorage.removeItem(STORAGE.accessToken);
    localStorage.removeItem(STORAGE.expiration);
    localStorage.removeItem(STORAGE.refreshToken);
    localStorage.removeItem(STORAGE.scopes);
    this.authError.set(message);
    this.authenticated.set(false);
  }

  /** Isolé pour pouvoir être remplacé dans les tests. */
  redirect(url: string): void {
    window.location.href = url;
  }

  private async doRefresh(): Promise<string> {
    const refreshToken = localStorage.getItem(STORAGE.refreshToken);
    if (!refreshToken) {
      this.endSession('Ta session a expiré, reconnecte-toi.');
      throw new Error('Session Spotify expirée');
    }

    try {
      const tokens = await this.requestTokens({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      this.storeTokens(tokens);
      return tokens.access_token;
    } catch (error) {
      // 400/401 : refresh token expiré ou révoqué. Les autres erreurs (réseau, 5xx)
      // sont temporaires : on garde la session.
      if (error instanceof HttpErrorResponse && (error.status === 400 || error.status === 401)) {
        // Un autre onglet a pu renouveler les tokens entre-temps.
        const token = this.readValidAccessToken();
        if (token && localStorage.getItem(STORAGE.refreshToken) !== refreshToken) return token;
        this.endSession('Ta session a expiré, reconnecte-toi.');
      }
      throw error;
    }
  }

  private requestTokens(params: Record<string, string>): Promise<TokenResponse> {
    const body = new URLSearchParams({ client_id: this.clientId, ...params });
    return firstValueFrom(
      this.http.post<TokenResponse>(TOKEN_URL, body.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      })
    );
  }

  private storeTokens(tokens: TokenResponse): void {
    localStorage.setItem(STORAGE.accessToken, tokens.access_token);
    localStorage.setItem(STORAGE.expiration, String(Date.now() + tokens.expires_in * 1000));
    // Spotify ne renvoie pas toujours un nouveau refresh token : on garde alors l'ancien.
    if (tokens.refresh_token) {
      localStorage.setItem(STORAGE.refreshToken, tokens.refresh_token);
    }
  }

  private readValidAccessToken(): string | null {
    const expiration = Number(localStorage.getItem(STORAGE.expiration));
    return Date.now() < expiration - EXPIRATION_MARGIN_MS
      ? localStorage.getItem(STORAGE.accessToken)
      : null;
  }

  private hasSession(): boolean {
    // Session ouverte avant l'ajout d'une autorisation : il faut redemander l'accord.
    if (localStorage.getItem(STORAGE.scopes) !== SPOTIFY_SCOPES) return false;
    return !!localStorage.getItem(STORAGE.refreshToken) || !!this.readValidAccessToken();
  }

  private async createChallenge(verifier: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
}
