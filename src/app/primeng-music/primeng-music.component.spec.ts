import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { Playlist, SpotifyPage, SpotifyPlaylistItem, SpotifySavedTrack } from '../spotify.models';
import { SpotifyService } from '../spotify.service';
import { PrimengMusicComponent } from './primeng-music.component';

const playlist: Playlist = { id: 'p', name: 'P', image: '', selected: true };
const TOTAL = 1000;
const liked = (page: number, total = TOTAL): SpotifyPage<SpotifySavedTrack> => ({
  items: Array.from({ length: Math.min(50, total - page * 50) }, (_, i) => ({
    track: { id: `t${i + page * 50}`, name: `Titre ${i + page * 50}` },
  })),
  next: null,
  total,
});
const content = (ids: (string | null)[], next: string | null = null): SpotifyPage<SpotifyPlaylistItem> => ({
  items: ids.map((id) => ({ item: { id, name: '' } })),
  next,
  total: ids.length,
});

describe('PrimengMusicComponent', () => {
  let api: jasmine.SpyObj<SpotifyService>;
  let component: PrimengMusicComponent;

  beforeEach(() => {
    spyOn(console, 'error');
    api = jasmine.createSpyObj('SpotifyService', [
      'getUserLikedTracks',
      'getPlaylistItems',
      'addTrackToPlaylist',
      'removeTrackFromPlaylist',
      'playOnActiveDevice',
    ]);
    api.getUserLikedTracks.and.callFake((page) => of(liked(page)));
    api.getPlaylistItems.and.returnValue(of(content(['t0'])));
    TestBed.configureTestingModule({
      imports: [PrimengMusicComponent],
      providers: [{ provide: SpotifyService, useValue: api }],
    });
    component = TestBed.createComponent(PrimengMusicComponent).componentInstance;
  });

  const scrollTo = (first: number, last: number) => {
    component.scrollerOptions.onScrollIndexChange!({ first, last });
    tick(150);
  };
  const requestedPages = () => api.getUserLikedTracks.calls.allArgs().map(([page]) => page);

  describe('titres likés', () => {
    it('donne sa taille définitive à la liste dès la première page', fakeAsync(() => {
      component.ngOnInit();
      expect(component.likedTracks().length).toBe(TOTAL);
      expect(component.likedTracks()[49]?.id).toBe('t49');
      expect(component.likedTracks()[50]).toBeNull();
      expect(requestedPages()).toEqual([0]);

      scrollTo(30, 70);
      expect(component.likedTracks().length).toBe(TOTAL);
      expect(component.likedTracks()[50]?.id).toBe('t50');
    }));

    it('ne charge que les pages affichées, une seule fois', fakeAsync(() => {
      component.ngOnInit();
      scrollTo(790, 830);
      scrollTo(0, 40);
      scrollTo(795, 835);
      expect(requestedPages()).toEqual([0, 15, 16]);
      expect(component.likedTracks()[800]?.id).toBe('t800');
      expect(component.likedTracks()[400]).toBeNull();
    }));

    it('ne charge pas toutes les pages traversées en défilant vite', fakeAsync(() => {
      component.ngOnInit();
      for (let first = 0; first <= 900; first += 50) {
        component.scrollerOptions.onScrollIndexChange!({ first, last: first + 40 });
      }
      tick(150);
      expect(requestedPages()).toEqual([0, 18]);
    }));

    it('recharge la page en échec quand on réessaie', fakeAsync(() => {
      component.ngOnInit();
      api.getUserLikedTracks.and.returnValue(throwError(() => new Error('réseau')));
      scrollTo(100, 140);
      expect(component.hasError()).toBeTrue();

      api.getUserLikedTracks.and.callFake((page) => of(liked(page)));
      component.loadVisibleTracks();
      expect(component.hasError()).toBeFalse();
      expect(component.likedTracks()[100]?.id).toBe('t100');
    }));

    it('verrouille les titres sans identifiant', () => {
      api.getUserLikedTracks.and.returnValue(
        of({ items: [{ track: { id: null, name: 'Fichier local' } }], next: null, total: 1 })
      );
      component.ngOnInit();
      component.selectedPlaylists = [playlist];
      expect(component.likedTracks()[0]?.name).toBe('Fichier local');
      expect(component.isDisabled('p', '')).toBeTrue();
    });
  });

  describe('lecture', () => {
    const track = { id: 't1', name: 'Titre 1', artist: '', albumImage: '', songUrl: 'https://open.spotify.com/track/t1' };
    let open: jasmine.Spy;

    beforeEach(() => {
      open = spyOn(window, 'open').and.returnValue({} as Window);
      component.ngOnInit();
    });
    const click = (init: MouseEventInit = {}) => {
      const event = new MouseEvent('click', { cancelable: true, ...init });
      component.play(event, track);
      return event;
    };

    it("n'ouvre pas de fenêtre si le titre est lancé à distance", fakeAsync(() => {
      api.playOnActiveDevice.and.returnValue(of('Enceinte'));
      expect(click().defaultPrevented).toBeTrue();
      expect(component.playing()).toEqual({ track: 'Titre 1', device: 'Enceinte' });
      expect(open).not.toHaveBeenCalled();
      tick(4000);
      expect(component.playing()).toBeNull();
    }));

    it("ouvre Spotify si aucune lecture n'est en cours", () => {
      api.playOnActiveDevice.and.returnValue(of(null));
      click();
      expect(open).toHaveBeenCalledOnceWith(track.songUrl, '_blank');
    });

    it('ouvre Spotify après une erreur, et le clic suivant fonctionne encore', () => {
      api.playOnActiveDevice.and.returnValue(throwError(() => new Error('403')));
      click();
      click();
      expect(open).toHaveBeenCalledTimes(2);
    });

    it('prévient si le navigateur bloque la fenêtre', () => {
      open.and.returnValue(null);
      api.playOnActiveDevice.and.returnValue(of(null));
      click();
      expect(component.updateError()).toBeTruthy();
    });

    it('laisse le navigateur gérer Ctrl+clic', () => {
      expect(click({ ctrlKey: true }).defaultPrevented).toBeFalse();
      expect(api.playOnActiveDevice).not.toHaveBeenCalled();
    });
  });

  describe('playlists', () => {
    it('ne déverrouille les cases qu’une fois la playlist entièrement chargée', () => {
      const page2 = new Subject<SpotifyPage<SpotifyPlaylistItem>>();
      api.getPlaylistItems.and.callFake((_, url) => (url ? page2 : of(content(['t0', null], 'page2'))));
      component.selectedPlaylists = [playlist];
      expect(component.isSelected('p', 't0')).toBeTrue();
      expect(component.isDisabled('p', 't1')).toBeTrue();

      page2.next(content(['t1']));
      page2.complete();
      expect(component.isSelected('p', 't1')).toBeTrue();
      expect(component.isDisabled('p', 't1')).toBeFalse();
    });

    it('ne recharge pas une playlist déjà connue', () => {
      component.selectedPlaylists = [playlist];
      component.selectedPlaylists = [];
      component.selectedPlaylists = [playlist];
      expect(api.getPlaylistItems).toHaveBeenCalledTimes(1);
    });

    it('garde les cases verrouillées si le chargement échoue', () => {
      api.getPlaylistItems.and.returnValue(throwError(() => new Error('réseau')));
      component.selectedPlaylists = [playlist];
      expect(component.playlistStatus().get('p')).toBe('error');
      expect(component.isDisabled('p', 't0')).toBeTrue();
    });

    it('bloque une case pendant l’envoi puis la libère', () => {
      const response = new Subject<unknown>();
      api.addTrackToPlaylist.and.returnValue(response);
      component.selectedPlaylists = [playlist];
      component.toggleTrack('p', 't1', true);
      component.toggleTrack('p', 't1', false);
      expect(component.isSelected('p', 't1')).toBeTrue();
      expect(api.removeTrackFromPlaylist).not.toHaveBeenCalled();
      response.complete();
      expect(component.isDisabled('p', 't1')).toBeFalse();
    });

    it('annule la modification si Spotify la refuse', () => {
      api.removeTrackFromPlaylist.and.returnValue(throwError(() => new Error('403')));
      component.selectedPlaylists = [playlist];
      component.toggleTrack('p', 't0', false);
      expect(component.isSelected('p', 't0')).toBeTrue();
      expect(component.updateError()).toBeTruthy();
    });
  });
});
