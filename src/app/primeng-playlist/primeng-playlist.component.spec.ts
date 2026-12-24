import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { Playlist, SpotifyPage, SpotifyPlaylist, SpotifyUser } from '../spotify.models';
import { SpotifyService } from '../spotify.service';
import { PrimengPlaylistComponent } from './primeng-playlist.component';

const playlist = (id: string, owner = 'moi'): SpotifyPlaylist => ({
  id,
  name: id,
  owner: { id: owner },
  images: [{ url: `${id}.jpg`, width: null, height: null }],
});
const page = (items: (SpotifyPlaylist | null)[], next: string | null = null) => ({
  items,
  next,
  total: items.length,
});

describe('PrimengPlaylistComponent', () => {
  let api: jasmine.SpyObj<SpotifyService>;
  let fixture: ComponentFixture<PrimengPlaylistComponent>;
  let component: PrimengPlaylistComponent;
  let emitted: string[][];

  beforeEach(() => {
    localStorage.clear();
    spyOn(console, 'error');
    api = jasmine.createSpyObj('SpotifyService', ['getUserProfile', 'getUserPlaylists']);
    api.getUserProfile.and.returnValue(of({ id: 'moi' }));
    api.getUserPlaylists.and.returnValue(of(page([playlist('a'), playlist('b')])));
    TestBed.configureTestingModule({
      imports: [PrimengPlaylistComponent],
      providers: [{ provide: SpotifyService, useValue: api }],
    });
  });

  afterEach(() => localStorage.clear());

  function create(): void {
    fixture = TestBed.createComponent(PrimengPlaylistComponent);
    component = fixture.componentInstance;
    emitted = [];
    component.selectedPlaylistsChange.subscribe((list: Playlist[]) =>
      emitted.push(list.map(({ id }) => id))
    );
    fixture.detectChanges();
  }
  const ids = () => component.playlists().map(({ id }) => id);
  const stored = () => JSON.parse(localStorage.getItem('selectedPlaylists')!);

  it('attend le profil avant de filtrer les playlists', () => {
    const profile = new Subject<SpotifyUser>();
    api.getUserProfile.and.returnValue(profile);
    api.getUserPlaylists.and.returnValue(of(page([playlist('a'), playlist('x', 'autre'), null])));
    create();
    expect(api.getUserPlaylists).not.toHaveBeenCalled();
    profile.next({ id: 'moi' });
    expect(ids()).toEqual(['a']);
  });

  it('affiche aussi les playlists sans image', () => {
    api.getUserPlaylists.and.returnValue(
      of(page([{ ...playlist('vide'), images: null }, { ...playlist('vide2'), images: [] }]))
    );
    create();
    expect(ids()).toEqual(['vide', 'vide2']);
    expect(fixture.nativeElement.querySelectorAll('.no-image').length).toBe(2);
    expect(fixture.nativeElement.querySelector('img')).toBeNull();
  });

  it('charge toutes les pages', () => {
    api.getUserPlaylists.and.callFake((url) =>
      of(url ? page([playlist('b')]) : page([playlist('a')], 'page2'))
    );
    create();
    expect(ids()).toEqual(['a', 'b']);
    expect(component.isLoading()).toBeFalse();
  });

  it('restaure la sélection mémorisée sans l’écraser', () => {
    localStorage.setItem('selectedPlaylists', '["b"]');
    create();
    expect(emitted).toEqual([['b']]);
    expect(stored()).toEqual(['b']);
  });

  it('conserve la sélection des pages pas encore chargées', () => {
    localStorage.setItem('selectedPlaylists', '["b"]');
    const page2 = new Subject<SpotifyPage<SpotifyPlaylist>>();
    api.getUserPlaylists.and.callFake((url) => (url ? page2 : of(page([playlist('a')], 'page2'))));
    create();
    component.togglePlaylist('a', true);
    expect(stored()).toEqual(['b', 'a']);
    page2.next(page([playlist('b')]));
    expect(emitted.at(-1)).toEqual(['a', 'b']);
  });

  it('ignore une sélection mémorisée illisible', () => {
    localStorage.setItem('selectedPlaylists', '{oups');
    create();
    expect(ids()).toEqual(['a', 'b']);
  });

  it('propose de réessayer après une erreur', () => {
    api.getUserProfile.and.returnValue(throwError(() => new Error('réseau')));
    create();
    api.getUserProfile.and.returnValue(of({ id: 'moi' }));
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[role=alert] button').click();
    expect(ids()).toEqual(['a', 'b']);
    expect(component.hasError()).toBeFalse();
  });
});
