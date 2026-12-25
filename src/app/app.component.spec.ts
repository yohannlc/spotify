import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { NEVER } from 'rxjs';
import { AppComponent } from './app.component';
import { SpotifyAuthService } from './spotify-auth.service';
import { SpotifyService } from './spotify.service';

describe('AppComponent', () => {
  it("affiche la connexion puis l'application selon la session", () => {
    const isAuthenticated = signal(false);
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideNoopAnimations(),
        {
          provide: SpotifyAuthService,
          useValue: { isAuthenticated, authError: signal('Session expirée') },
        },
        {
          provide: SpotifyService,
          useValue: { getUserProfile: () => NEVER, getUserLikedTracks: () => NEVER },
        },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    const element: HTMLElement = fixture.nativeElement;

    fixture.detectChanges();
    expect(element.querySelector('app-welcome')).toBeTruthy();
    expect(element.querySelector('app-primeng-music')).toBeNull();

    isAuthenticated.set(true);
    fixture.detectChanges();
    expect(element.querySelector('app-welcome')).toBeNull();
    expect(element.querySelector('app-primeng-music')).toBeTruthy();
  });
});
