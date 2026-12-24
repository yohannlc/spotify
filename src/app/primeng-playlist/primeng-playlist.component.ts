import { Component, DestroyRef, EventEmitter, OnInit, Output, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, expand, map, switchMap } from 'rxjs';
import { Playlist, SpotifyPlaylist, pickImage } from '../spotify.models';
import { SpotifyService } from '../spotify.service';

const STORAGE_KEY = 'selectedPlaylists';
const MAX_PLAYLISTS = 200;

@Component({
  selector: 'app-primeng-playlist',
  templateUrl: './primeng-playlist.component.html',
  styleUrls: ['./primeng-playlist.component.css'],
  standalone: true,
})
export class PrimengPlaylistComponent implements OnInit {
  @Output() selectedPlaylistsChange = new EventEmitter<Playlist[]>();

  readonly playlists = signal<Playlist[]>([]);
  readonly isLoading = signal(false);
  readonly hasError = signal(false);

  private readonly spotifyService = inject(SpotifyService);
  private readonly destroyRef = inject(DestroyRef);

  /** Sélection mémorisée, y compris les playlists pas encore chargées. */
  private readonly selectedIds = readStoredIds();

  ngOnInit(): void {
    this.loadPlaylists();
  }

  loadPlaylists(): void {
    this.playlists.set([]);
    this.hasError.set(false);
    this.isLoading.set(true);

    // Le profil est nécessaire en premier : il sert à ne garder que les playlists
    // de l'utilisateur, les seules qu'il peut modifier.
    this.spotifyService
      .getUserProfile()
      .pipe(
        switchMap((user) =>
          this.spotifyService.getUserPlaylists(null).pipe(
            expand((page) =>
              page.next && this.playlists().length < MAX_PLAYLISTS
                ? this.spotifyService.getUserPlaylists(page.next)
                : EMPTY
            ),
            map((page) => this.toOwnPlaylists(page.items, user.id))
          )
        ),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe({
        next: (playlists) => {
          this.playlists.update((current) => [...current, ...playlists]);
          if (playlists.some((playlist) => playlist.selected)) this.emitSelection();
        },
        error: (error) => {
          console.error('Erreur lors de la récupération des playlists', error);
          this.isLoading.set(false);
          this.hasError.set(true);
        },
        complete: () => this.isLoading.set(false),
      });
  }

  togglePlaylist(id: string, selected: boolean): void {
    if (selected) this.selectedIds.add(id);
    else this.selectedIds.delete(id);

    this.playlists.update((playlists) =>
      playlists.map((playlist) => (playlist.id === id ? { ...playlist, selected } : playlist))
    );
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...this.selectedIds]));
    this.emitSelection();
  }

  private emitSelection(): void {
    this.selectedPlaylistsChange.emit(this.playlists().filter((playlist) => playlist.selected));
  }

  private toOwnPlaylists(items: (SpotifyPlaylist | null)[], userId: string): Playlist[] {
    return items
      .filter((item): item is SpotifyPlaylist => item?.owner?.id === userId)
      .map((item) => ({
        id: item.id,
        name: item.name,
        image: pickImage(item.images),
        selected: this.selectedIds.has(item.id),
      }));
  }
}

function readStoredIds(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}
