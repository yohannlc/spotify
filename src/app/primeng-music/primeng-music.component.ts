import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  Input,
  OnInit,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ScrollerOptions } from 'primeng/api';
import { TableModule } from 'primeng/table';
import { EMPTY, Subject, auditTime, catchError, expand, finalize, map, of, switchMap, timer } from 'rxjs';
import { Playlist, SpotifySavedTrack, Track, pickImage } from '../spotify.models';
import { LIKED_TRACKS_PAGE_SIZE, SpotifyService } from '../spotify.service';

/** Pendant un défilement rapide, on ne charge les pages traversées que par intervalles. */
const SCROLL_LOAD_INTERVAL_MS = 150;

/** Durée d'affichage du message « Lecture sur… ». */
const PLAYING_MESSAGE_MS = 4000;

/** Durée du glissement des colonnes vers leur nouvelle place. */
const COLUMN_MOVE_MS = 300;

type LoadStatus = 'loading' | 'loaded' | 'error';

@Component({
  selector: 'app-primeng-music',
  templateUrl: './primeng-music.component.html',
  styleUrls: ['./primeng-music.component.css'],
  standalone: true,
  imports: [TableModule],
})
export class PrimengMusicComponent implements OnInit {
  private playlists: Playlist[] = [];

  /** Nom de la playlist survolée ; il reste en place pendant le fondu de sortie. */
  readonly tooltip = signal({ name: '', x: 0, bottom: 0 });
  readonly tooltipVisible = signal(false);

  @Input()
  set selectedPlaylists(playlists: Playlist[]) {
    this.tooltipVisible.set(false);
    this.animateColumns(this.playlists, playlists);
    this.playlists = playlists;
    playlists
      .filter((playlist) => !this.playlistStatus().has(playlist.id))
      .forEach((playlist) => this.loadPlaylistTracks(playlist.id));
  }
  get selectedPlaylists(): Playlist[] {
    return this.playlists;
  }

  /** Hauteur fixe des lignes, nécessaire au défilement virtuel. */
  readonly rowHeight = 64;

  /**
   * Une entrée par titre liké, null tant que sa page n'est pas chargée. La liste prend
   * sa taille définitive dès la première page : si elle grandissait ensuite, PrimeNG
   * remesurerait la zone de défilement et ferait remonter l'utilisateur en haut.
   */
  readonly likedTracks = signal<(Track | null)[]>([]);
  readonly isLoading = signal(false);
  readonly hasError = signal(false);
  readonly updateError = signal<string | null>(null);
  /** Dernière lecture lancée à distance, affichée brièvement. */
  readonly playing = signal<{ track: string; device: string } | null>(null);

  /** État de chargement du contenu de chaque playlist, par id. */
  readonly playlistStatus = signal<ReadonlyMap<string, LoadStatus>>(new Map());

  /** Cases cochées et modifications en cours d'envoi : "playlistId|trackId". */
  private readonly membership = signal<ReadonlySet<string>>(new Set());
  private readonly pending = signal<ReadonlySet<string>>(new Set());

  /** Pages de titres likés chargées ou en cours de chargement. */
  private readonly requestedPages = new Set<number>();
  private visibleRows = { first: 0, last: 1 };
  private readonly scrolled = new Subject<void>();
  private readonly playRequests = new Subject<Track>();

  readonly scrollerOptions: ScrollerOptions = {
    numToleratedItems: 10,
    delay: 0,
    onScrollIndexChange: (rows: { first: number; last: number }) => {
      this.visibleRows = rows;
      this.scrolled.next();
    },
  };

  private readonly spotifyService = inject(SpotifyService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  ngOnInit(): void {
    this.scrolled
      .pipe(auditTime(SCROLL_LOAD_INTERVAL_MS), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        // Après une erreur, seul le bouton « Réessayer » relance le chargement.
        if (!this.hasError()) this.loadVisibleTracks();
      });
    this.loadVisibleTracks();
    this.listenToPlayRequests();
  }

  // --- COLONNES ---

  /**
   * Fait glisser les colonnes de leur ancienne place à la nouvelle. Seul le contenu des
   * cellules bouge : leur fond opaque masquerait les colonnes croisées.
   */
  private animateColumns(before: Playlist[], after: Playlist[]): void {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const oldCenters = new Map(
      this.columnContents('thead tr').map((content, i) => [before[i]?.id, centerOf(content)])
    );
    if (!oldCenters.size) return;

    afterNextRender(
      () => {
        const headers = this.element.querySelectorAll('th.playlist-cell');
        const shifts = after.map(({ id }, i) => {
          const oldCenter = oldCenters.get(id);
          return oldCenter === undefined || !headers[i] ? 0 : oldCenter - centerOf(headers[i]);
        });
        this.element.querySelectorAll('tr').forEach((row) =>
          this.columnContents(row).forEach((content, i) => {
            if (Math.abs(shifts[i]) < 1) return;
            content.animate([{ transform: `translateX(${shifts[i]}px)` }, { transform: 'none' }], {
              duration: COLUMN_MOVE_MS,
              easing: 'ease-in-out',
            });
          })
        );
      },
      { injector: this.injector }
    );
  }

  /** Pochette ou case de chaque colonne d'une ligne, dans l'ordre. */
  private columnContents(row: Element | string): Element[] {
    const element = typeof row === 'string' ? this.element.querySelector(row) : row;
    return element ? Array.from(element.querySelectorAll('.playlist-image, .checkbox')) : [];
  }

  // --- LECTURE ---

  /** Le lien reste un vrai lien : Ctrl+clic ou clic molette ouvrent Spotify comme d'habitude. */
  play(event: MouseEvent, track: Track): void {
    if (!track.id || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    this.playRequests.next(track);
  }

  private listenToPlayRequests(): void {
    this.playRequests
      .pipe(
        // Si l'utilisateur clique sur un autre titre entre-temps, seul le dernier compte.
        switchMap((track) =>
          this.spotifyService.playOnActiveDevice(track.id).pipe(
            catchError((error) => {
              console.error('Lecture à distance impossible', error);
              return of(null);
            }),
            map((device) => ({ track, device }))
          )
        ),
        switchMap(({ track, device }) => {
          if (!device) {
            this.playing.set(null);
            this.openInSpotify(track);
            return EMPTY;
          }
          this.playing.set({ track: track.name, device });
          return timer(PLAYING_MESSAGE_MS);
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(() => this.playing.set(null));
  }

  private openInSpotify(track: Track): void {
    const opened = window.open(track.songUrl, '_blank');
    if (opened) opened.opener = null;
    else this.updateError.set("Le navigateur a bloqué l'ouverture de Spotify. Autorise les fenêtres pour ce site.");
  }

  // --- TITRES LIKÉS ---

  /** Charge les pages affichées à l'écran qui ne l'ont pas encore été. */
  loadVisibleTracks(): void {
    this.hasError.set(false);
    const { first, last } = this.visibleRows;
    const lastPage = Math.floor(Math.max(first, last - 1) / LIKED_TRACKS_PAGE_SIZE);
    for (let page = Math.floor(first / LIKED_TRACKS_PAGE_SIZE); page <= lastPage; page++) {
      if (!this.requestedPages.has(page)) this.loadTracksPage(page);
    }
  }

  private loadTracksPage(page: number): void {
    this.requestedPages.add(page);
    this.isLoading.set(true);

    this.spotifyService
      .getUserLikedTracks(page)
      .pipe(
        finalize(() => this.isLoading.set(false)),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe({
        next: ({ items, total }) => {
          this.likedTracks.update((current) => {
            const tracks = current.length ? [...current] : new Array<Track | null>(total).fill(null);
            const offset = page * LIKED_TRACKS_PAGE_SIZE;
            items.slice(0, tracks.length - offset).forEach((item, i) => (tracks[offset + i] = toTrack(item)));
            return tracks;
          });
        },
        error: (error) => {
          console.error('Erreur lors de la récupération des titres likés', error);
          this.requestedPages.delete(page);
          this.hasError.set(true);
        },
      });
  }

  // --- CONTENU DES PLAYLISTS ---

  showTooltip(event: MouseEvent, playlist: Playlist): void {
    const column = event.currentTarget as HTMLElement;
    const image = column.querySelector('.playlist-image')!.getBoundingClientRect();
    const panel = column.closest('.panel')!.getBoundingClientRect();
    this.tooltip.set({
      name: playlist.name,
      x: image.left + image.width / 2 - panel.left,
      bottom: panel.bottom - image.top + 8,
    });
    this.tooltipVisible.set(true);
  }

  loadPlaylistTracks(playlistId: string): void {
    this.setPlaylistStatus(playlistId, 'loading');

    this.spotifyService
      .getPlaylistItems(playlistId, null)
      .pipe(
        expand(({ next }) => (next ? this.spotifyService.getPlaylistItems(playlistId, next) : EMPTY)),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe({
        next: ({ items }) => {
          const keys = items
            .map((entry) => (entry?.item ?? entry?.track)?.id)
            .filter((id) => !!id)
            .map((id) => toKey(playlistId, id!));
          this.membership.update((current) => new Set([...current, ...keys]));
        },
        error: (error) => {
          console.error(`Erreur lors du chargement de la playlist ${playlistId}`, error);
          this.setPlaylistStatus(playlistId, 'error');
        },
        complete: () => this.setPlaylistStatus(playlistId, 'loaded'),
      });
  }

  isSelected(playlistId: string, trackId: string): boolean {
    return this.membership().has(toKey(playlistId, trackId));
  }

  /**
   * Une case n'est modifiable qu'une fois la playlist entièrement chargée (sinon un
   * titre déjà présent paraît absent et serait ajouté en double), et tant qu'aucune
   * modification n'est en cours d'envoi pour cette même case.
   */
  isDisabled(playlistId: string, trackId: string): boolean {
    return (
      !trackId ||
      this.playlistStatus().get(playlistId) !== 'loaded' ||
      this.pending().has(toKey(playlistId, trackId))
    );
  }

  toggleTrack(playlistId: string, trackId: string, checked: boolean): void {
    if (this.isDisabled(playlistId, trackId)) return;

    const key = toKey(playlistId, trackId);
    this.updateError.set(null);
    this.pending.update((set) => withKey(set, key, true));
    // Mise à jour immédiate de l'affichage, annulée si Spotify refuse.
    this.membership.update((set) => withKey(set, key, checked));

    const request$ = checked
      ? this.spotifyService.addTrackToPlaylist(playlistId, trackId)
      : this.spotifyService.removeTrackFromPlaylist(playlistId, trackId);

    // Pas de takeUntilDestroyed : la modification ne doit pas être annulée en route.
    request$.pipe(finalize(() => this.pending.update((set) => withKey(set, key, false)))).subscribe({
      error: (error) => {
        console.error('Erreur lors de la modification de la playlist', error);
        this.membership.update((set) => withKey(set, key, !checked));
        this.updateError.set("La modification de la playlist n'a pas été enregistrée.");
      },
    });
  }

  private setPlaylistStatus(playlistId: string, status: LoadStatus): void {
    this.playlistStatus.update((current) => new Map(current).set(playlistId, status));
  }
}

function centerOf(element: Element): number {
  const { left, width } = element.getBoundingClientRect();
  return left + width / 2;
}

function toKey(playlistId: string, trackId: string): string {
  return `${playlistId}|${trackId}`;
}

function withKey(set: ReadonlySet<string>, key: string, present: boolean): Set<string> {
  const copy = new Set(set);
  if (present) copy.add(key);
  else copy.delete(key);
  return copy;
}

function toTrack(item: SpotifySavedTrack | null): Track {
  const track = item?.track;
  return {
    id: track?.id ?? '',
    name: track?.name || 'Titre indisponible',
    artist: track?.artists?.map((artist) => artist.name).join(', ') || 'Artiste inconnu',
    albumImage: pickImage(track?.album?.images),
    songUrl: track?.id
      ? track.external_urls?.spotify ?? `https://open.spotify.com/track/${track.id}`
      : '',
  };
}
