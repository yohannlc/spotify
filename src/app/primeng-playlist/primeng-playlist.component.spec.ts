import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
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
      providers: [provideNoopAnimations(), { provide: SpotifyService, useValue: api }],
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

  it('déroule la liste avec la flèche et la replie avec Échap', () => {
    create();
    const arrow: HTMLElement = fixture.nativeElement.querySelector('.open-button');
    const expanded = () => {
      fixture.detectChanges();
      return arrow.getAttribute('aria-expanded');
    };
    expect(expanded()).toBe('false');
    arrow.click();
    expect(expanded()).toBe('true');
    arrow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(expanded()).toBe('false');
  });

  describe('avec beaucoup de playlists', () => {
    beforeEach(() => {
      api.getUserPlaylists.and.returnValue(
        of(page(['Été', 'Rock', 'Jazz', 'Rock 90'].map((name) => playlist(name))))
      );
      create();
    });
    const select = (...names: string[]) => names.forEach((name) => component.togglePlaylist(name, true));
    /** Playlists seules et groupes, de haut en bas. */
    const list = () => component.entries().map(({ key }) => key);
    /** Glisse une playlist ou un groupe dans la liste, ou une playlist dans le groupe `to`. */
    const drag = (id: string, to: string, currentIndex = 0) =>
      component.drop({ item: { data: id }, container: { data: to }, currentIndex } as Parameters<
        typeof component.drop
      >[0]);
    const createGroup = (name: string, ...ids: string[]) => {
      component.saveGroup(name);
      ids.forEach((id, index) => drag(id, name, index));
    };
    const groupIds = () => Object.fromEntries(component.groups().map(({ name, ids }) => [name, ids]));

    it('cherche sans tenir compte des accents ni des majuscules', () => {
      createGroup('A', 'Rock');
      createGroup('B', 'Jazz');
      const found = () =>
        component.visibleEntries().map(({ key, playlists }) => [key, ...playlists.map(({ id }) => id)]);
      component.search.set('ROCK');
      expect(found()).toEqual([
        ['group:A', 'Rock'],
        ['Rock 90', 'Rock 90'],
      ]);
      component.search.set('ete');
      expect(found()).toEqual([['Été', 'Été']]);
    });

    it("affiche les colonnes dans l'ordre de la liste et le mémorise", () => {
      select('Jazz', 'Rock', 'Été');
      expect(emitted.at(-1)).toEqual(['Été', 'Rock', 'Jazz']);
      drag('Jazz', '', 0);
      expect(emitted.at(-1)).toEqual(['Jazz', 'Été', 'Rock']);
      createGroup('A', 'Rock');
      expect(emitted.at(-1)).toEqual(['Rock', 'Jazz', 'Été']);
      create();
      expect(emitted.at(-1)).toEqual(['Rock', 'Jazz', 'Été']);
    });

    it("affiche en haut les playlists absentes de l'ordre mémorisé", () => {
      localStorage.setItem('playlistOrder', '["Rock 90","Rock","Été"]');
      create();
      expect(list()).toEqual(['Jazz', 'Rock 90', 'Rock', 'Été']);
    });

    it('active ou désactive tout un groupe sans toucher aux autres playlists', () => {
      createGroup('Soirée', 'Rock', 'Jazz');

      const [group] = component.groups();
      expect(group.name).toBe('Soirée');
      expect(component.isPartlyActiveGroup(group)).toBeFalse();
      select('Été', 'Jazz');
      expect(component.isPartlyActiveGroup(group)).toBeTrue();
      component.toggleGroup(group);
      expect(emitted.at(-1)).toEqual(['Rock', 'Jazz', 'Été']);
      expect(component.isActiveGroup(group)).toBeTrue();
      expect(component.isPartlyActiveGroup(group)).toBeFalse();
      component.toggleGroup(group);
      expect(emitted.at(-1)).toEqual(['Été']);
    });

    it("déplace une playlist d'un groupe à l'autre sans changer la sélection", () => {
      select('Rock');
      createGroup('A', 'Rock', 'Jazz');
      createGroup('B');
      expect(list()).toEqual(['group:B', 'group:A', 'Été', 'Rock 90']);

      drag('Rock', 'B');
      expect(groupIds()).toEqual({ A: ['Jazz'], B: ['Rock'] });
      drag('Été', 'B', 1);
      expect(groupIds()).toEqual({ A: ['Jazz'], B: ['Rock', 'Été'] });
      // Chaque groupe est entouré de deux espaces : 7 = après « Rock 90 », en bas.
      drag('Jazz', '', 7);
      expect(groupIds()).toEqual({ A: [], B: ['Rock', 'Été'] });
      expect(list()).toEqual(['group:B', 'group:A', 'Rock 90', 'Jazz']);
      expect(emitted.at(-1)).toEqual(['Rock']);
    });

    it('déplace un groupe parmi les playlists seules et le mémorise', () => {
      select('Été', 'Rock', 'Jazz');
      createGroup('A', 'Jazz');
      expect(list()).toEqual(['group:A', 'Été', 'Rock', 'Rock 90']);
      expect(emitted.at(-1)).toEqual(['Jazz', 'Été', 'Rock']);
      // Espace, espace, Été : le groupe passe juste après.
      drag('group:A', '', 3);
      expect(list()).toEqual(['Été', 'group:A', 'Rock', 'Rock 90']);
      expect(emitted.at(-1)).toEqual(['Été', 'Jazz', 'Rock']);
      expect(groupIds()).toEqual({ A: ['Jazz'] });

      component.startRenaming('A');
      component.renameGroup('Z');
      create();
      expect(list()).toEqual(['Été', 'group:Z', 'Rock', 'Rock 90']);
    });

    it('place une playlist seule juste avant ou juste après un groupe', () => {
      createGroup('A');
      createGroup('B');
      // Avant l'espace du premier groupe, puis après l'espace qui suit ce groupe.
      drag('Rock', '', 0);
      expect(list().slice(0, 3)).toEqual(['Rock', 'group:B', 'group:A']);
      drag('Rock', '', 3);
      expect(list().slice(0, 3)).toEqual(['group:B', 'Rock', 'group:A']);
    });

    it('remplace un groupe supprimé par ses playlists', () => {
      createGroup('A', 'Jazz', 'Rock');
      drag('group:A', '', 3);
      component.deleteGroup('A');
      expect(list()).toEqual(['Été', 'Jazz', 'Rock', 'Rock 90']);
    });

    /** Glisse la première ligne vers le bas, à la souris ; la fonction rendue la dépose. */
    const dragFirstRow = (distance: number) => {
      // Sur un écran étroit, la liste est masquée tant qu'elle n'est pas déroulée.
      component.isOpen.set(true);
      fixture.detectChanges();
      document.getAnimations().forEach((animation) => animation.finish());
      const row: HTMLElement = fixture.nativeElement.querySelector('.item');
      const { left, top } = row.getBoundingClientRect();
      const mouse = (target: EventTarget, type: string, y: number) =>
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, detail: 1, buttons: 1, clientX: left + 10, clientY: top + 10 + y })
        );
      mouse(row.querySelector('.handle')!, 'mousedown', 0);
      for (const part of [0.2, 0.6, 1]) {
        mouse(document, 'mousemove', distance * part);
        fixture.detectChanges();
      }
      return { left, release: () => mouse(document, 'mouseup', distance) };
    };

    it('ne décale pas la playlist au moment où on la dépose', async () => {
      const { left, release } = dragFirstRow(50);
      const preview = document.querySelector('.cdk-drag-preview')!;
      const before = preview.getBoundingClientRect();
      expect(before.width).toBeGreaterThan(0);
      expect(before.left).toBeCloseTo(left, 0);

      const dropped = new Promise((resolve) => component.selectedPlaylistsChange.subscribe(resolve));
      release();
      // L'animation vers l'emplacement final part de là où la playlist a été lâchée.
      expect(preview.classList).toContain('cdk-drag-animating');
      expect(preview.getBoundingClientRect().left).toBeCloseTo(before.left, 0);
      expect(preview.getBoundingClientRect().top).toBeCloseTo(before.top, 0);
      await dropped;
    });

    it('ne fait pas bouger les lignes voisines après le dépôt', async () => {
      const { release } = dragFirstRow(100);
      const dropped = new Promise<void>((resolve) =>
        component.selectedPlaylistsChange.subscribe(() => {
          // Comme le tableau, qui mesure ses colonnes dès qu'il reçoit la sélection.
          document.body.getBoundingClientRect();
          resolve();
        })
      );
      release();
      await dropped;
      fixture.detectChanges();
      expect(list()).toEqual(['Rock', 'Jazz', 'Été', 'Rock 90']);
      const rows: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('.item'));
      expect(rows.flatMap((row) => row.getAnimations())).toEqual([]);
    });

    it('ajoute à la fin dans un groupe replié', () => {
      createGroup('A', 'Rock', 'Jazz');
      component.toggleCollapsed('A');
      drag('Été', 'A', 0);
      expect(groupIds()).toEqual({ A: ['Rock', 'Jazz', 'Été'] });
    });

    it('crée un groupe vide, même si des playlists sont actives ou après une suppression', () => {
      select('Rock');
      component.saveGroup('  G ');
      expect(groupIds()).toEqual({ G: [] });
      drag('Jazz', 'G');
      component.deleteGroup('G');
      expect(localStorage.getItem('playlistGroups')).toBe('[]');
      component.saveGroup('G');
      expect(groupIds()).toEqual({ G: [] });
    });

    it("n'écrase pas un groupe du même nom", () => {
      createGroup('G', 'Jazz');
      component.saveGroup('G');
      expect(groupIds()).toEqual({ G: ['Jazz'] });
      expect(component.isNameTaken()).toBeTrue();
    });

    it('renomme un groupe en gardant ses playlists et sa place', () => {
      createGroup('A', 'Rock');
      createGroup('B');
      fixture.detectChanges();
      component.startRenaming('A');
      component.renameGroup('B');
      expect(component.isNameTaken()).toBeTrue();
      component.renameGroup(' Soirée ');
      expect(component.renamedGroup()).toBeNull();
      expect(component.groups()).toEqual([
        { name: 'B', ids: [] },
        { name: 'Soirée', ids: ['Rock'] },
      ]);
      expect(JSON.parse(localStorage.getItem('playlistGroups')!)).toEqual(component.groups());
    });

    it('garde le nom du groupe si le nouveau est vide, ou déjà pris en quittant le champ', () => {
      createGroup('A');
      createGroup('B');
      component.startRenaming('A');
      component.renameGroup('  ');
      component.startRenaming('A');
      component.leaveRenaming('B');
      expect(component.renamedGroup()).toBeNull();
      expect(component.isNameTaken()).toBeFalse();
      expect(Object.keys(groupIds())).toEqual(['B', 'A']);
    });

    it("annule le renommage avec la croix, sans supprimer le groupe", () => {
      createGroup('A');
      component.startRenaming('A');
      fixture.detectChanges();
      fixture.nativeElement.querySelector('.group [aria-label=Annuler]').click();
      fixture.detectChanges();
      expect(component.renamedGroup()).toBeNull();
      expect(Object.keys(groupIds())).toEqual(['A']);
    });
  });
});
