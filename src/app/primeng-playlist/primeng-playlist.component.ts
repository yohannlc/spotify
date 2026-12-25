import { animate, style, transition, trigger } from '@angular/animations';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDragHandle,
  CdkDragPlaceholder,
  CdkDragPreview,
  CdkDropList,
  DragRef,
  Point,
} from '@angular/cdk/drag-drop';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  EventEmitter,
  Injector,
  OnInit,
  Output,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, expand, map, switchMap } from 'rxjs';
import { Playlist, PlaylistGroup, SpotifyPlaylist, pickImage } from '../spotify.models';
import { SpotifyService } from '../spotify.service';

const SELECTION_KEY = 'selectedPlaylists';
const GROUPS_KEY = 'playlistGroups';
const ORDER_KEY = 'playlistOrder';
/** Préfixe des groupes dans l'ordre de la liste ; un id Spotify ne contient pas de « : ». */
const GROUP_PREFIX = 'group:';
const MAX_PLAYLISTS = 200;

/** Part de la ligne glissée qui doit recouvrir une autre ligne du même groupe pour la déplacer. */
const EDGE_INSET = 0.25;
/** Recul à partir duquel le glissement change de sens. */
const TURN_PX = 4;

/** Une ligne ajoutée ou retirée s'ouvre ou se referme : le reste de la liste glisse sans à-coup. */
const hidden = style({
  height: 0,
  marginBottom: 0,
  paddingTop: 0,
  paddingBottom: 0,
  opacity: 0,
  overflow: 'hidden',
});
const rowAnimation = trigger('row', [
  transition(':enter', [hidden, animate('250ms ease-in-out')]),
  transition(':leave', [style({ overflow: 'hidden' }), animate('250ms ease-in-out', hidden)]),
]);

/** Élément de la liste : un groupe avec ses playlists, ou une playlist seule. */
interface Entry {
  key: string;
  group?: PlaylistGroup;
  playlists: Playlist[];
}

@Component({
  selector: 'app-primeng-playlist',
  templateUrl: './primeng-playlist.component.html',
  styleUrls: ['./primeng-playlist.component.css'],
  standalone: true,
  imports: [
    CdkDrag,
    CdkDragHandle,
    CdkDragPlaceholder,
    CdkDragPreview,
    CdkDropList,
    CdkScrollable,
    NgTemplateOutlet,
  ],
  animations: [rowAnimation],
})
export class PrimengPlaylistComponent implements OnInit {
  /** Playlists actives, dans l'ordre des colonnes du tableau. */
  @Output() selectedPlaylistsChange = new EventEmitter<Playlist[]>();

  readonly playlists = signal<Playlist[]>([]);
  readonly isLoading = signal(false);
  readonly hasError = signal(false);

  readonly search = signal('');
  readonly groups = signal<PlaylistGroup[]>(readStored(GROUPS_KEY).filter(isGroup));
  readonly isNamingGroup = signal(false);
  /** Nom actuel du groupe en train d'être renommé. */
  readonly renamedGroup = signal<string | null>(null);
  /** Le nom saisi est déjà celui d'un groupe. */
  readonly isNameTaken = signal(false);
  /** Sur mobile, la liste se déroule sous l'en-tête. */
  readonly isOpen = signal(false);
  /** Coupe les transitions au chargement, pendant une recherche et après un glissement. */
  readonly isStill = signal(false);

  /** Ids actifs, y compris ceux pas encore chargés. */
  private readonly selectedIds = signal<string[]>(readStored(SELECTION_KEY).filter(isString));
  /** Ordre choisi pour les groupes et les playlists seules ; vide tant que rien n'a été déplacé. */
  private readonly order = signal<string[]>(readStored(ORDER_KEY).filter(isString));

  /** Groupes et playlists seules, de haut en bas. Ce qui n'a pas encore de place est en tête. */
  readonly entries = computed<Entry[]>(() => {
    const grouped = new Set(this.groups().flatMap(({ ids }) => ids));
    const rank = new Map(this.order().map((key, index) => [key, index]));
    const rankOf = ({ key, group }: Entry) => rank.get(key) ?? (group ? -2 : -1);
    return [
      ...this.groups().map((group) => ({
        key: GROUP_PREFIX + group.name,
        group,
        playlists: this.toPlaylists(group.ids),
      })),
      ...this.playlists()
        .filter(({ id }) => !grouped.has(id))
        .map((playlist) => ({ key: playlist.id, playlists: [playlist] })),
    ].sort((a, b) => rankOf(a) - rankOf(b));
  });
  /** Éléments affichés ; une recherche masque ceux sans résultat. */
  readonly visibleEntries = computed(() =>
    this.search()
      ? this.entries()
          .map((entry) => ({
            ...entry,
            playlists: entry.playlists.filter((playlist) => this.matches(playlist)),
          }))
          .filter(({ playlists }) => playlists.length)
      : this.entries()
  );
  /** Playlists actives, dans l'ordre de la liste. */
  readonly active = computed(() => {
    const selected = new Set(this.selectedIds());
    const playlists = new Set(this.entries().flatMap((entry) => entry.playlists));
    return [...playlists].filter(({ id }) => selected.has(id));
  });

  readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  private readonly spotifyService = inject(SpotifyService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly groupNameInput = viewChild<ElementRef<HTMLInputElement>>('groupName');
  private readonly newNameInput = viewChild<ElementRef<HTMLInputElement>>('newName');
  private readonly dropLists = viewChildren(CdkDropList);
  /** Sens du glissement en cours, et position la plus avancée dans ce sens. */
  private dragged: { isDown: boolean; furthest: number } | null = null;
  /** La playlist glissée est-elle au-dessus d'un groupe ? */
  private isOverGroup = false;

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
            map((page) => toOwnPlaylists(page.items, user.id))
          )
        ),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe({
        next: (playlists) => {
          this.withoutAnimation();
          this.playlists.update((current) => [...current, ...playlists]);
          if (playlists.some(({ id }) => this.selectedIds().includes(id))) this.emitSelection();
        },
        error: (error) => {
          console.error('Erreur lors de la récupération des playlists', error);
          this.isLoading.set(false);
          this.hasError.set(true);
        },
        complete: () => this.isLoading.set(false),
      });
  }

  setSearch(search: string): void {
    this.withoutAnimation();
    this.search.set(search);
  }

  // --- SÉLECTION ---

  isActive(id: string): boolean {
    return this.selectedIds().includes(id);
  }

  togglePlaylist(id: string, selected: boolean): void {
    const others = this.selectedIds().filter((other) => other !== id);
    this.select(selected ? [...others, id] : others);
  }

  clearSelection(): void {
    this.select([]);
  }

  // --- GLISSER-DÉPOSER ---

  /**
   * Listes entre lesquelles une playlist peut passer, par id. Le CDK ne relie pas de lui-même
   * des listes imbriquées.
   */
  readonly dropListIds = computed(() => [
    'playlists',
    ...this.groups().map(({ name }) => GROUP_PREFIX + name),
  ]);

  /** Un groupe ne se range pas dans un autre groupe. */
  readonly acceptsPlaylists = (drag: CdkDrag<string>) => !drag.data.startsWith(GROUP_PREFIX);

  /** La liste contient les groupes : au-dessus d'un groupe, c'est lui qui reçoit la playlist. */
  readonly isOutsideGroups = () => !this.isOverGroup;

  /**
   * Position transmise au CDK pendant le glissement d'une playlist. Il utiliserait le pointeur ;
   * on lui donne plutôt le bord de la ligne qui avance : en bas si elle descend, en haut si elle
   * monte. Elle change de groupe dès que ce bord touche la frontière, qui n'est donc jamais cachée.
   */
  readonly followEdge = (pointer: Point, _: DragRef, row: DOMRect, grabbedAt: Point): Point => {
    // Le CDK mémorise la position des listes au début du glissement. Or les groupes se décalent
    // pendant qu'une playlist les traverse : on la met à jour avant chaque mouvement.
    for (const { element, _dropListRef } of this.dropLists()) {
      const { top, right, bottom, left, width, height } = element.nativeElement.getBoundingClientRect();
      // Propriété interne du CDK, sans équivalent public.
      Object.assign(_dropListRef, { _domRect: { top, right, bottom, left, width, height } });
    }

    const top = pointer.y - grabbedAt.y;
    const last = (this.dragged ??= { isDown: top >= row.top, furthest: top });
    if (last.isDown ? top > last.furthest : top < last.furthest) last.furthest = top;
    // Un léger tremblement de la main n'est pas un changement de sens.
    else if (Math.abs(top - last.furthest) > TURN_PX) this.dragged = { isDown: !last.isDown, furthest: top };

    const x = row.left + row.width / 2;
    const y = this.targetY(x, top, row.height, this.dragged.isDown);
    this.isOverGroup = !!groupAt(x, y);

    // Le CDK place le coin de la ligne sur la position rendue : on la ramène sous le pointeur.
    const preview = document.querySelector<HTMLElement>('.cdk-drag-preview');
    if (preview) preview.style.translate = `${row.left - x}px ${top - y}px`;
    return { x, y };
  };

  private targetY(x: number, top: number, height: number, isDown: boolean): number {
    // Au-delà de la liste visible, on vise son premier ou son dernier élément.
    const list = this.dropLists()[0].element.nativeElement;
    const [inner, visible] = [list, list.parentElement!].map((element) => element.getBoundingClientRect());
    const clamp = (y: number) =>
      Math.min(Math.max(y, inner.top + 1, visible.top + 1), inner.bottom - 1, visible.bottom - 1);

    const edge = clamp(isDown ? top + height : top);
    const current = document.querySelector('.cdk-drag-placeholder')?.closest('.group') ?? null;
    const next = groupAt(x, edge);
    if (next === current) {
      // Dans le même groupe, une ligne s'écarte quand elle est recouverte en partie.
      const inset = clamp(top + height * (isDown ? 1 - EDGE_INSET : EDGE_INSET));
      return groupAt(x, inset) === current ? inset : edge;
    }

    // Le CDK insère toujours avant l'élément visé, même en montant. On vise donc l'espace qui
    // borde la frontière, pour arriver juste derrière elle et non un cran trop loin.
    const { top: groupTop, bottom: groupBottom } = (next ?? current)!.getBoundingClientRect();
    const border = next
      ? isDown ? groupTop + 1 : groupBottom - 2
      : isDown ? groupBottom + 1 : groupTop - 1;
    return Math.abs(border - edge) < height ? border : edge;
  }

  stopFollowing(): void {
    this.dragged = null;
    this.isOverGroup = false;
  }

  drop(event: CdkDragDrop<string, string, string>): void {
    const key = event.item.data;
    const name = event.container.data;
    if (name) {
      // Dans un groupe replié, la position n'est pas visible : on ajoute à la fin.
      const isCollapsed = this.groups().some((group) => group.name === name && group.collapsed);
      return this.move(key, name, isCollapsed ? Infinity : event.currentIndex);
    }
    // Le CDK compte aussi les deux espaces qui entourent chaque groupe.
    const before = this.entries()
      .flatMap((entry) => (entry.group ? [null, entry.key, null] : [entry.key]))
      .filter((other) => other !== key)
      .slice(0, event.currentIndex);
    this.move(key, '', before.filter((other) => other !== null).length);
  }

  /** Monte ou descend d'un cran une playlist dans son groupe, ou un élément de la liste, au clavier. */
  moveWithKeyboard(event: Event, name: string, key: string, step: 1 | -1): void {
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    const group = this.groups().find((other) => other.name === name);
    const keys = group
      ? this.toPlaylists(group.ids).map(({ id }) => id)
      : this.entries().map((entry) => entry.key);
    const index = keys.indexOf(key) + step;
    if (index < 0 || this.isLoading()) return;
    this.move(key, name, index);
    // Le déplacement de la ligne dans la page peut faire perdre le focus à la poignée.
    setTimeout(() => handle.focus());
  }

  /**
   * Place une playlist dans le groupe `name`, en la retirant des autres. Si `name` est vide,
   * place une playlist seule ou un groupe dans la liste.
   */
  private move(key: string, name: string, index: number): void {
    this.withoutAnimation();
    if (!name) {
      const others = this.entries()
        .map((entry) => entry.key)
        .filter((other) => other !== key);
      this.storeOrder([...others.slice(0, index), key, ...others.slice(index)]);
    }
    this.storeGroups(
      this.groups().map((group) => ({
        ...group,
        ids:
          group.name === name
            ? this.insert(group.ids, key, index)
            : group.ids.filter((other) => other !== key),
      }))
    );
    // La liste est réordonnée avant de prévenir le tableau : il mesure ses colonnes aussitôt, ce
    // qui animerait les lignes que le CDK vient de remettre à zéro, et les ferait sauter.
    this.changeDetector.detectChanges();
    this.emitSelection();
  }

  /** Place `id` à la position `index` parmi les playlists affichées, sans perdre celles pas encore chargées. */
  private insert(ids: string[], id: string, index: number): string[] {
    const loaded = this.toPlaylists(ids).map((playlist) => playlist.id);
    const notLoaded = ids.filter((other) => !loaded.includes(other));
    const others = loaded.filter((other) => other !== id);
    return [...others.slice(0, index), id, ...others.slice(index), ...notLoaded];
  }

  // --- GROUPES ---

  isActiveGroup(group: PlaylistGroup): boolean {
    const playlists = this.toPlaylists(group.ids);
    return playlists.length > 0 && playlists.every(({ id }) => this.isActive(id));
  }

  isPartlyActiveGroup(group: PlaylistGroup): boolean {
    return !this.isActiveGroup(group) && this.toPlaylists(group.ids).some(({ id }) => this.isActive(id));
  }

  /** Active toutes les playlists du groupe, ou les désactive si elles le sont déjà ; les autres ne changent pas. */
  toggleGroup(group: PlaylistGroup): void {
    const selected = this.selectedIds();
    this.select(
      this.isActiveGroup(group)
        ? selected.filter((id) => !group.ids.includes(id))
        : [...selected, ...group.ids.filter((id) => !selected.includes(id))]
    );
  }

  toggleNamingGroup(): void {
    this.isNamingGroup.update((isNaming) => !isNaming);
    this.isNameTaken.set(false);
    if (!this.isNamingGroup()) return;
    afterNextRender(() => this.groupNameInput()?.nativeElement.focus(), { injector: this.injector });
  }

  /** Crée un groupe vide en haut de la liste, sauf si le nom est déjà pris. */
  saveGroup(input: string): void {
    const name = input.trim();
    if (!name) return;
    this.isNameTaken.set(this.groups().some((group) => group.name === name));
    if (this.isNameTaken()) return;
    this.storeGroups([{ name, ids: [] }, ...this.groups()]);
    this.isNamingGroup.set(false);
  }

  startRenaming(name: string): void {
    this.isNamingGroup.set(false);
    this.isNameTaken.set(false);
    this.renamedGroup.set(name);
    afterNextRender(() => this.newNameInput()?.nativeElement.select(), { injector: this.injector });
  }

  cancelRenaming(): void {
    this.renamedGroup.set(null);
    this.isNameTaken.set(false);
  }

  /** Renomme le groupe ; un nom vide ou inchangé annule. */
  renameGroup(input: string): void {
    const oldName = this.renamedGroup();
    const name = input.trim();
    if (oldName === null) return;
    if (!name || name === oldName) return this.cancelRenaming();
    this.isNameTaken.set(this.groups().some((group) => group.name === name));
    if (this.isNameTaken()) return;
    this.withoutAnimation();
    this.storeGroups(
      this.groups().map((group) => (group.name === oldName ? { ...group, name } : group))
    );
    const oldKey = GROUP_PREFIX + oldName;
    this.storeOrder(this.order().map((key) => (key === oldKey ? GROUP_PREFIX + name : key)));
    this.renamedGroup.set(null);
  }

  /** En quittant le champ, le nom est enregistré, sauf s'il est déjà pris. */
  leaveRenaming(input: string): void {
    // Le champ retiré de la page perd aussi le focus : il n'y a alors plus rien à faire.
    if (this.renamedGroup() === null) return;
    this.renameGroup(input);
    if (this.isNameTaken()) this.cancelRenaming();
  }

  toggleCollapsed(name: string): void {
    this.storeGroups(
      this.groups().map((group) =>
        group.name === name ? { ...group, collapsed: !group.collapsed } : group
      )
    );
  }

  /** Supprime le groupe ; ses playlists prennent sa place dans la liste. */
  deleteGroup(name: string): void {
    this.storeOrder(
      this.entries().flatMap(({ key, group, playlists }) =>
        group?.name === name ? playlists.map(({ id }) => id) : key
      )
    );
    this.storeGroups(this.groups().filter((group) => group.name !== name));
    this.emitSelection();
  }

  private withoutAnimation(): void {
    this.isStill.set(true);
    afterNextRender(() => setTimeout(() => this.isStill.set(false)), { injector: this.injector });
  }

  private storeOrder(keys: string[]): void {
    this.order.set(keys);
    localStorage.setItem(ORDER_KEY, JSON.stringify(keys));
  }

  private storeGroups(groups: PlaylistGroup[]): void {
    this.groups.set(groups);
    localStorage.setItem(GROUPS_KEY, JSON.stringify(groups));
  }

  private select(ids: string[]): void {
    this.selectedIds.set(ids);
    localStorage.setItem(SELECTION_KEY, JSON.stringify(ids));
    this.emitSelection();
  }

  private emitSelection(): void {
    this.selectedPlaylistsChange.emit(this.active());
  }

  private toPlaylists(ids: string[]): Playlist[] {
    const byId = new Map(this.playlists().map((playlist) => [playlist.id, playlist]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  private matches(playlist: Playlist): boolean {
    return normalize(playlist.name).includes(normalize(this.search()));
  }
}

function toOwnPlaylists(items: (SpotifyPlaylist | null)[], userId: string): Playlist[] {
  return items
    .filter((item): item is SpotifyPlaylist => item?.owner?.id === userId)
    .map((item) => ({ id: item.id, name: item.name, image: pickImage(item.images) }));
}

/** Groupe affiché à cet endroit de l'écran, null en dehors des groupes. */
function groupAt(x: number, y: number): Element | null {
  return document.elementFromPoint(x, y)?.closest('.group') ?? null;
}

/** Pour chercher sans tenir compte des majuscules ni des accents. */
function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

function readStored(key: string): unknown[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isGroup(value: unknown): value is PlaylistGroup {
  const group = value as PlaylistGroup | null;
  return isString(group?.name) && Array.isArray(group.ids) && group.ids.every(isString);
}
