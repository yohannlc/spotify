import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SpotifyAuthService } from '../spotify-auth.service';
import { WelcomeComponent } from './welcome.component';

describe('WelcomeComponent', () => {
  const authError = signal<string | null>(null);
  let auth: jasmine.SpyObj<SpotifyAuthService>;
  let component: WelcomeComponent;

  beforeEach(() => {
    authError.set(null);
    spyOn(window.history, 'replaceState');
    spyOn(console, 'error');
    auth = jasmine.createSpyObj<SpotifyAuthService>(
      'SpotifyAuthService',
      ['startLogin', 'handleAuthorizationCode'],
      { authError }
    );
    TestBed.configureTestingModule({
      imports: [WelcomeComponent],
      providers: [{ provide: SpotifyAuthService, useValue: auth }],
    });
    component = TestBed.createComponent(WelcomeComponent).componentInstance;
  });

  it('redirige vers Spotify à la première visite', async () => {
    await component.handleVisit(new URLSearchParams());
    expect(auth.startLogin).toHaveBeenCalled();
  });

  it('traite le code renvoyé par Spotify', async () => {
    await component.handleVisit(new URLSearchParams('code=abc&state=xyz'));
    expect(auth.handleAuthorizationCode).toHaveBeenCalledOnceWith('abc', 'xyz');
    expect(auth.startLogin).not.toHaveBeenCalled();
  });

  it("ne boucle pas quand l'utilisateur refuse l'accès", async () => {
    await component.handleVisit(new URLSearchParams('error=access_denied'));
    expect(auth.startLogin).not.toHaveBeenCalled();
    expect(authError()).toBeTruthy();
  });

  it("ne boucle pas quand l'échange du code échoue", async () => {
    auth.handleAuthorizationCode.and.rejectWith(new Error('refusé'));
    await component.handleVisit(new URLSearchParams('code=abc'));
    expect(auth.startLogin).not.toHaveBeenCalled();
    expect(authError()).toBeTruthy();
  });
});
