import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, from, retry, switchMap, throwError, timer } from 'rxjs';
import { SPOTIFY_API_URL } from './spotify.service';
import { SpotifyAuthService } from './spotify-auth.service';

const MAX_RETRIES = 3;
const MAX_WAIT_MS = 30_000;

/**
 * Pour les appels à l'API Spotify uniquement :
 * - ajoute le token (renouvelé si besoin) ;
 * - sur un 401, renouvelle le token et rejoue la requête une fois ;
 * - sur un 429, attend le délai demandé par Spotify puis réessaie.
 */
export const spotifyInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith(`${SPOTIFY_API_URL}/`)) return next(req);

  const auth = inject(SpotifyAuthService);
  const send = (token: string) =>
    next(req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })).pipe(
      retry({ count: MAX_RETRIES, delay: waitForRateLimit })
    );

  return from(auth.getValidAccessToken()).pipe(
    switchMap((token) =>
      send(token).pipe(
        catchError((error) => {
          if (!isStatus(error, 401)) return throwError(() => error);
          return from(auth.refreshAccessToken()).pipe(
            switchMap(send),
            catchError((retryError) => {
              if (isStatus(retryError, 401) && auth.isAuthenticated()) {
                auth.endSession('Spotify a refusé la connexion, reconnecte-toi.');
              }
              return throwError(() => retryError);
            })
          );
        })
      )
    )
  );
};

function waitForRateLimit(error: unknown, attempt: number) {
  if (!isStatus(error, 429)) return throwError(() => error);
  const retryAfter = Number((error as HttpErrorResponse).headers.get('Retry-After'));
  const wait = retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** (attempt - 1);
  return wait > MAX_WAIT_MS ? throwError(() => error) : timer(wait);
}

function isStatus(error: unknown, status: number): boolean {
  return error instanceof HttpErrorResponse && error.status === status;
}
