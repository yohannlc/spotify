import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SpotifyAuthService } from './spotify-auth.service';

describe('SpotifyAuthService', () => {
  let auth: SpotifyAuthService;
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    auth = TestBed.inject(SpotifyAuthService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  async function login(): Promise<URLSearchParams> {
    const redirect = spyOn(auth, 'redirect');
    await auth.startLogin();
    return new URL(redirect.calls.mostRecent().args[0]).searchParams;
  }

  it('demande une autorisation PKCE avec un state', async () => {
    const params = await login();
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(params.get('state')).toBeTruthy();
  });

  it('ouvre la session quand le state correspond', async () => {
    const params = await login();
    const done = auth.handleAuthorizationCode('code', params.get('state'));
    http
      .expectOne('https://accounts.spotify.com/api/token')
      .flush({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
    await done;
    expect(auth.isAuthenticated()).toBeTrue();
    expect(localStorage.getItem('spotifyRefreshToken')).toBe('r');
  });

  it('rejette un state inattendu sans appeler Spotify', async () => {
    await login();
    await expectAsync(auth.handleAuthorizationCode('code', 'autre')).toBeRejected();
    expect(auth.isAuthenticated()).toBeFalse();
  });

  it("redemande l'accord si la session date d'avant une nouvelle autorisation", () => {
    localStorage.setItem('spotifyRefreshToken', 'r');
    localStorage.setItem('spotifyScopes', 'user-library-read');
    TestBed.resetTestingModule().configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    expect(TestBed.inject(SpotifyAuthService).isAuthenticated()).toBeFalse();
  });
});
