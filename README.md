# Vinheim Launcher

Launcher Windows du serveur **Vinheim RP** (nanos world). DA « manga » validée le 2026-10-23 (maquette Colonne v2) :
colonne sombre à gauche (logo rouge officiel, runes verticales, menu Anton, coup de pinceau rouge sous l'onglet actif, bouton
unique en bas), le monde à droite, cases noires coupées en biais ; seule l'annonce est un encadré papier. Plaques plates, un seul
cadre par bouton, pas de verre, pas d'effet de survol ni d'animation.

Écrans : **connexion obligatoire** (1. Discord, 2. Steam ouvert sur ce PC), puis Accueil, Installation, Whitelist, Profil, Paramètres.
Le bouton du bas fait toujours la prochaine étape (`playAction`, `src/shared/action.ts`) : Installer le jeu → Télécharger la map →
Téléchargement x % (clic = pause) → Mettre à jour → Déposer ma candidature / En attente du conseil → Jouer.
Electron + electron-vite + React + TypeScript strict.

## Démarrage

```powershell
cd D:\VikingRP\8.Launcher
npm.cmd install
npm.cmd run dev
```

`npm.cmd run typecheck` · `npm.cmd run lint` · `npm.cmd test` · `npm.cmd run build` · `npm.cmd run package` (installateur NSIS dans `dist/`).

## Ce qui marche pour de vrai

- **Statut du serveur** : requête A2S sur le `query_port` (nombre de joueurs, carte, latence), toutes les 30 s.
- **Détection de nanos world** : Steam (registre + `libraryfolders.vdf`), app 2189700 (Playtest) ou 1841660.
- **Jouer** : `steam://run/<appid>//<arguments>`. Arguments `+connect {ip}:{port}` (format lu par le jeu, vérifié dans son binaire).
  Pour les changer : `CONNECT_ARGS` (`src/shared/contracts.ts`) et publier une version.
- **Installer** : ouvre l'installation Steam de nanos world Playtest.
- **Paramètres** : fermer au lancement, démarrer avec Windows (`%APPDATA%/vinheim-launcher/settings.json`). L'adresse du serveur n'est pas un réglage joueur.

## Map (Cloudflare R2)

Le launcher télécharge la map dans `<nanos world>/Assets` (`MapService`, `src/main/services/MapService.ts`).
URL du manifeste : `VINHEIM_MAP_MANIFEST_URL` dans `.env` (figée au build). Vide = pas de téléchargement, le bouton passe à Jouer.

Manifeste JSON public (même bucket R2) :

```json
{ "version": "0.3.3", "name": "VinlandHiver", "baseUrl": "https://map.vinheim.fr",
  "files": [ { "path": "Assets/vinheim-map/Content/Map.umap", "size": 123456, "sha256": "<64 hex>" } ] }
```

- `path` relatif au dossier de nanos world, **obligatoirement sous `Assets/`** (le reste est refusé) ; `url` par fichier possible à la place de `baseUrl`.
- Chaque fichier est écrit en `.part`, son sha256 vérifié, puis remplacé. Une nouvelle version ne retélécharge que les fichiers changés
  (suivi dans `%APPDATA%/vinheim-launcher/map-state.json`). Pause = clic sur la barre ; reprise sans perdre les fichiers finis.
- Paramètres > « Mises à jour de la map » (activé par défaut) : une nouvelle version se télécharge seule au démarrage.

## Adresse du serveur de jeu

L'adresse se règle sur le site, pas dans le launcher (`resolveGameServer`, `src/shared/validation.ts`) :

1. **Panel du bot** : `gameServer` du flux public (site admin > Launcher > Réglages > Serveur de jeu), gardé en cache disque.
2. **Build** : `VINHEIM_SERVER_HOST` / `_PORT` / `_QUERY_PORT` du `.env` ou de l'environnement au moment du build
   (`define` dans `electron.vite.config.ts`), sinon `127.0.0.1:7807` / `7808`.

L'accueil affiche l'adresse utilisée (`ip:port`, bouton copier) pour se connecter à la main dans nanos world.
Sur le PC qui héberge le serveur, l'IP publique ne répond souvent pas depuis chez soi : si elle se tait et qu'un serveur
répond sur `127.0.0.1` (mêmes ports), le launcher l'utilise tout seul pour le statut et le bouton Jouer (`queryStatus`, `src/main/index.ts`).

## Mise à jour automatique

`electron-updater` lit les GitHub Releases de `Yvss91/vinheim-launcher` (bloc `publish` du `package.json`) au démarrage puis toutes les 4 h,
télécharge en fond et installe à la fermeture (ou bouton « Redémarrer » sur l'accueil). Désactivé en dev.

**Publier une version** : monter `version` dans `package.json`, puis
`powershell -ExecutionPolicy Bypass -File scripts\Publier-Version.ps1` (build sans adresse de serveur figée, release avec
`Setup.exe`, `.blockmap` et `latest.yml`).

## Panel du bot Discord

L'accueil lit le flux public du panel du bot (`7.BotDiscord`, Next.js sur Vercel) : `GET {panel}/api/public/launcher`,
sans jeton (le launcher est distribué à tous les joueurs, aucun secret n'y est embarqué).

- **Actus** (« Chroniques ») : épinglées d'abord, étiquette, date, image ; un clic ouvre le lien s'il pointe vers Discord ou le panel.
- **Discord** : bouton du bandeau = lien d'invitation réglé dans le panel (repli : `LINKS.discord`), membres / en ligne, état et ping du bot.
- **Message du jour** : bandeau en haut de l'accueil s'il est rempli dans le panel.
- **Événements** : giveaways en cours (lot, compte à rebours, participants) et concours d'invitations (top 5).

`CommunityService` (processus principal) valide la réponse (zod, tolérant), la garde dans `%APPDATA%/vinheim-launcher/community-cache.json`
et la ressert hors ligne. Rafraîchi toutes les 2 min (bouton ↻ pour forcer).

- **Serveur de jeu** : `gameServer: { host, port, queryPort }` (null si l'adresse est vide dans le panel) ; `downloadUrl` = lien de l'installateur.

**Pointer vers le panel** : `VINHEIM_PANEL_URL` dans `.env` (dev et build ; la valeur est figée dans le build), sinon
`DEFAULT_PANEL_URL` dans `src/shared/contracts.ts`.

## Compte Discord, whitelist, signalements (API launcher du panel)

Contrat : `7.BotDiscord/docs/launcher-api.md` (v1). Tout passe par le processus principal (`AccountService`, IPC `account:*`) ;
le renderer n'a ni jeton ni accès réseau (`DesktopPlatformApiClient`, `src/renderer/src/services/PlatformApiClient.ts`).

- **Connexion** (Profil ou Whitelist) : `POST /api/launcher/link/start`, la page `url` s'ouvre dans le navigateur, le launcher affiche
  le même code et interroge `GET /api/launcher/link/poll` toutes les 2 s (10 min au plus, bouton Annuler).
- **Jeton** (30 jours) : chiffré par `safeStorage` dans `%APPDATA%/vinheim-launcher/account-token.bin`. Sans chiffrement Windows,
  rien n'est écrit : la connexion tient jusqu'à la fermeture. `GET /api/launcher/me` au démarrage et au retour sur la fenêtre ;
  un 401 efface le jeton, une panne du panel garde le jeton (état « hors ligne »).
- **Candidature RP** (onglet Whitelist), uniquement dans le launcher (la page web /candidature est retirée) : `GET /api/launcher/application` donne l'intro et les questions du Panel Staff (courte = champ, longue = zone de texte, obligatoires marquées) ;
  « Enregistrer le brouillon » / « Envoyer ma candidature » = `PUT /api/launcher/application { answers, steamId, submit }` (403 fermées, 409 déjà en examen ou SteamID pris, 400 réponse manquante).
  Lecture seule (réponses, statut, mot du conseil) quand le panel renvoie `editable: false`. Statut et ban viennent de `/me`.
- **SteamID** : jamais tapé par le joueur. `SteamAccountService` lit `HKCU\Software\Valve\Steam\ActiveProcess\ActiveUser` (id 32 bits + 76561197960265728),
  sinon l'utilisateur `MostRecent` de `<SteamPath>/config/loginusers.vdf`. Pas de Steam : « Steam non détecté : lance Steam puis Actualiser », envoi bloqué.
- **Grades** : `staffLevel` du panel -> 10-20 `helper`, 30 `moderator`, 40+ `administrator` ; l'onglet Conseil s'ouvre dès 10. Un banni perd `launcher.use`.
- **Signaler** (Profil) : catégorie joueur / bug / autre + texte (5 à 1000 caractères) -> `POST /api/launcher/report` ; 401, 429 et 400 ont leur message.
- **Déconnexion** : `POST /api/launcher/logout` (révoque) puis suppression du jeton, même si le panel ne répond pas.

Mock hors ligne pour travailler l'interface : `VITE_API_MODE="mock"` dans `.env`, pris en compte par `npm run dev` seulement (jamais dans un build).
Encore à faire : modules staff de l'onglet Conseil.

## Configuration

Copier `.env.example` en `.env` : adresse et ports du serveur par défaut (MAIN local : 7807 / 7808), adresse du panel du bot.

## Sécurité

`contextIsolation`, sandbox, CSP, liste blanche IPC ; réglages validés par zod (pas de caractères de shell dans
l'adresse ni les arguments) ; seuls les liens Discord et ceux du panel s'ouvrent dans le navigateur ; images distantes en https uniquement.
