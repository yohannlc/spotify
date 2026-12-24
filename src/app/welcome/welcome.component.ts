import { Component, OnInit, inject } from '@angular/core';
import { SpotifyAuthService } from '../spotify-auth.service';

@Component({
  selector: 'app-welcome',
  standalone: true,
  templateUrl: './welcome.component.html',
  styleUrl: './welcome.component.css',
})
export class WelcomeComponent implements OnInit {
  private readonly auth = inject(SpotifyAuthService);
  readonly error = this.auth.authError;

  async ngOnInit(): Promise<void> {
    await this.handleVisit(new URLSearchParams(window.location.search));
  }

  login(): void {
    void this.auth.startLogin();
  }

  /**
   * Redirige vers Spotify à la première visite, ou traite le retour de Spotify.
   * Après une erreur on ne redirige jamais automatiquement, pour éviter une
   * boucle de connexion : l'utilisateur relance avec le bouton.
   */
  async handleVisit(params: URLSearchParams): Promise<void> {
    const code = params.get('code');
    const refused = params.has('error');

    if (code || refused) {
      // Le code est à usage unique : on nettoie l'URL avant tout rechargement.
      window.history.replaceState(null, '', '/');
    }

    if (code) {
      try {
        await this.auth.handleAuthorizationCode(code, params.get('state'));
      } catch (error) {
        console.error('Échec de la connexion à Spotify', error);
        this.error.set('La connexion à Spotify a échoué.');
      }
    } else if (refused) {
      this.error.set("L'accès à Spotify a été refusé.");
    } else if (!this.error()) {
      await this.auth.startLogin();
    }
  }
}
