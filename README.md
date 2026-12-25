# yspo

Application Angular pour ranger ses titres likés Spotify dans ses playlists : chaque titre est une ligne, chaque playlist active une colonne, et une case à cocher ajoute ou retire le titre.

## Développement

```bash
npm install
npm start        # http://127.0.0.1:8888
npm test         # tests unitaires (Karma + Chrome)
npm run build    # build de production dans dist/spotify
```

Utiliser `127.0.0.1` et non `localhost` : l'adresse doit correspondre à l'URI de redirection déclarée dans le [tableau de bord Spotify](https://developer.spotify.com/dashboard).

| Environnement | URI de redirection |
| --- | --- |
| Développement | `http://127.0.0.1:8888/callback` |
| Production | `https://yspo.vercel.app/callback` |

En production, l'hébergeur doit servir `index.html` pour `/callback`.

## Organisation

| Fichier (`src/app`) | Rôle |
| --- | --- |
| `spotify-auth.service.ts` | Connexion (Authorization Code + PKCE), stockage et renouvellement des tokens |
| `spotify.interceptor.ts` | Ajoute le token aux appels API, gère les erreurs 401 et 429 |
| `spotify.service.ts` | Appels à l'API Spotify |
| `spotify.models.ts` | Types de l'API et de l'application |
| `welcome/` | Écran de connexion |
| `primeng-playlist/` | Recherche, sélection, ordre et groupes de playlists |
| `primeng-music/` | Tableau des titres likés |

## Limites

- Les colonnes du tableau suivent l'ordre de la liste des playlists.
- La sélection, l'ordre et les groupes sont enregistrés dans le navigateur, pas dans Spotify.
- Environ 200 playlists chargées au maximum. Les titres likés sont chargés au fil du défilement, sans limite.
- Le bouton de lecture lance le titre sur l'appareil où Spotify est déjà en cours de lecture (compte Premium requis). Sinon, il ouvre le titre dans Spotify.
- Seules les playlists appartenant à l'utilisateur sont affichées.
