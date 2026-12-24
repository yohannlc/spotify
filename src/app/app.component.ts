import { Component, inject } from '@angular/core';
import { PrimengMusicComponent } from './primeng-music/primeng-music.component';
import { PrimengPlaylistComponent } from './primeng-playlist/primeng-playlist.component';
import { SpotifyAuthService } from './spotify-auth.service';
import { Playlist } from './spotify.models';
import { WelcomeComponent } from './welcome/welcome.component';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css'],
  standalone: true,
  imports: [WelcomeComponent, PrimengPlaylistComponent, PrimengMusicComponent],
})
export class AppComponent {
  readonly isAuthenticated = inject(SpotifyAuthService).isAuthenticated;
  selectedPlaylists: Playlist[] = [];
}
