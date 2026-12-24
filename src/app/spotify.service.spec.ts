import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { SPOTIFY_SCOPES, SpotifyAuthService } from './spotify-auth.service';
import { spotifyInterceptor } from './spotify.interceptor';
import { SpotifyService } from './spotify.service';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const ME_URL = 'https://api.spotify.com/v1/me';
const unauthorized = { status: 401, statusText: 'Unauthorized' };

describe('SpotifyService et son intercepteur', () => {
  let service: SpotifyService;
  let auth: SpotifyAuthService;
  let http: HttpTestingController;

  function setup(expiresIn: number): void {
    localStorage.clear();
    localStorage.setItem('spotifyAccessToken', 'ancien');
    localStorage.setItem('spotifyTokenExpiration', String(Date.now() + expiresIn));
    localStorage.setItem('spotifyRefreshToken', 'refresh');
    localStorage.setItem('spotifyScopes', SPOTIFY_SCOPES);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([spotifyInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    service = TestBed.inject(SpotifyService);
    auth = TestBed.inject(SpotifyAuthService);
    http = TestBed.inject(HttpTestingController);
  }

  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  it('ajoute le token aux appels API', fakeAsync(() => {
    setup(3_600_000);
    service.getUserProfile().subscribe();
    flushMicrotasks();
    const req = http.expectOne(ME_URL);
    expect(req.request.headers.get('Authorization')).toBe('Bearer ancien');
    req.flush({ id: 'moi' });
  }));

  it('utilise les routes /items et le format attendu par Spotify', fakeAsync(() => {
    setup(3_600_000);
    const url = 'https://api.spotify.com/v1/playlists/p1/items';
    service.getPlaylistItems('p1', null).subscribe();
    service.addTrackToPlaylist('p1', 't1').subscribe();
    service.removeTrackFromPlaylist('p1', 't1').subscribe();
    flushMicrotasks();

    http.expectOne(`${url}?limit=100`).flush({ items: [], next: null, total: 0 });
    const add = http.expectOne({ url, method: 'POST' });
    expect(add.request.body).toEqual({ uris: ['spotify:track:t1'] });
    add.flush({});
    const remove = http.expectOne({ url, method: 'DELETE' });
    expect(remove.request.body).toEqual({ items: [{ uri: 'spotify:track:t1' }] });
    remove.flush({});
  }));

  describe('lecture à distance', () => {
    const PLAY_URL = `${ME_URL}/player/play?device_id=d1`;
    let result: string | null | undefined;

    function play(state: object | null): void {
      setup(3_600_000);
      result = undefined;
      service.playOnActiveDevice('t1').subscribe({
        next: (device) => (result = device),
        error: () => (result = 'erreur'),
      });
      flushMicrotasks();
      if (state) http.expectOne(`${ME_URL}/player`).flush(state);
      else http.expectOne(`${ME_URL}/player`).flush(null, { status: 204, statusText: 'No Content' });
      flushMicrotasks();
    }
    const device = { id: 'd1', name: 'Enceinte salon', is_restricted: false };

    it("lance le titre sur l'appareil en cours de lecture", fakeAsync(() => {
      play({ is_playing: true, device });
      const req = http.expectOne({ url: PLAY_URL, method: 'PUT' });
      expect(req.request.body).toEqual({ uris: ['spotify:track:t1'] });
      req.flush('', { status: 204, statusText: 'No Content' });
      expect(result).toBe('Enceinte salon');
    }));

    it("ne lance rien si aucune lecture n'est en cours", fakeAsync(() => {
      play(null);
      expect(result).toBeNull();
    }));

    it('ne lance rien si la lecture est en pause', fakeAsync(() => {
      play({ is_playing: false, device });
      expect(result).toBeNull();
    }));

    it('ne lance rien sur un appareil non pilotable', fakeAsync(() => {
      play({ is_playing: true, device: { ...device, is_restricted: true } });
      expect(result).toBeNull();
    }));

    it('signale un refus de Spotify, par exemple sans Premium', fakeAsync(() => {
      play({ is_playing: true, device });
      http.expectOne(PLAY_URL).flush('', { status: 403, statusText: 'Forbidden' });
      expect(result).toBe('erreur');
    }));
  });

  it('renouvelle une seule fois un token expiré pour des appels simultanés', fakeAsync(() => {
    setup(-1);
    service.getUserProfile().subscribe();
    service.getUserLikedTracks(2).subscribe();
    flushMicrotasks();

    const refresh = http.expectOne(TOKEN_URL);
    expect(refresh.request.body).toContain('grant_type=refresh_token');
    expect(refresh.request.headers.has('Authorization')).toBeFalse();
    refresh.flush({ access_token: 'nouveau', expires_in: 3600 });
    flushMicrotasks();

    const me = http.expectOne(ME_URL);
    expect(me.request.headers.get('Authorization')).toBe('Bearer nouveau');
    me.flush({ id: 'moi' });
    http.expectOne(`${ME_URL}/tracks?limit=50&offset=100`).flush({ items: [], next: null, total: 0 });
    expect(localStorage.getItem('spotifyRefreshToken')).toBe('refresh');
  }));

  it('rejoue la requête après un 401', fakeAsync(() => {
    setup(3_600_000);
    let id = '';
    service.getUserProfile().subscribe((user) => (id = user.id));
    flushMicrotasks();
    http.expectOne(ME_URL).flush(null, unauthorized);
    flushMicrotasks();
    http.expectOne(TOKEN_URL).flush({ access_token: 'nouveau', expires_in: 3600 });
    flushMicrotasks();
    http.expectOne(ME_URL).flush({ id: 'moi' });
    expect(id).toBe('moi');
  }));

  it('ferme la session si le token renouvelé est aussi refusé', fakeAsync(() => {
    setup(3_600_000);
    service.getUserProfile().subscribe({ error: () => undefined });
    flushMicrotasks();
    http.expectOne(ME_URL).flush(null, unauthorized);
    flushMicrotasks();
    http.expectOne(TOKEN_URL).flush({ access_token: 'nouveau', expires_in: 3600 });
    flushMicrotasks();
    http.expectOne(ME_URL).flush(null, unauthorized);
    expect(auth.isAuthenticated()).toBeFalse();
    expect(auth.authError()).toBeTruthy();
  }));

  it('garde la session si le renouvellement échoue temporairement', fakeAsync(() => {
    setup(-1);
    let status = 0;
    service.getUserProfile().subscribe({ error: (e: HttpErrorResponse) => (status = e.status) });
    flushMicrotasks();
    http.expectOne(TOKEN_URL).flush(null, { status: 503, statusText: 'Unavailable' });
    flushMicrotasks();
    expect(status).toBe(503);
    expect(auth.isAuthenticated()).toBeTrue();
  }));

  it('ferme la session si le refresh token est révoqué', fakeAsync(() => {
    setup(-1);
    service.getUserProfile().subscribe({ error: () => undefined });
    flushMicrotasks();
    http.expectOne(TOKEN_URL).flush({ error: 'invalid_grant' }, { status: 400, statusText: 'Bad Request' });
    flushMicrotasks();
    expect(auth.isAuthenticated()).toBeFalse();
  }));

  it('respecte Retry-After sur un 429', fakeAsync(() => {
    setup(3_600_000);
    service.getUserProfile().subscribe();
    flushMicrotasks();
    http.expectOne(ME_URL).flush(null, {
      status: 429,
      statusText: 'Too Many Requests',
      headers: { 'Retry-After': '2' },
    });
    tick(1999);
    http.expectNone(ME_URL);
    tick(1);
    http.expectOne(ME_URL).flush({ id: 'moi' });
  }));
});
