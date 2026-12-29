# Vinheim Launcher

Launcher Windows du serveur de roleplay viking **Vinheim RP** (nanos world).

## Installer

1. Installe **nanos world** sur Steam (gratuit). Le launcher peut aussi ouvrir l'installation Steam pour toi.
2. Télécharge `Vinheim-Launcher-<version>-Setup.exe` dans les [Releases](../../releases/latest).
3. Lance l'installateur.

### Avertissement Windows SmartScreen

L'installateur n'est pas signé : Windows affiche « Windows a protégé votre ordinateur ».
Clique sur **Informations complémentaires**, puis sur **Exécuter quand même**.

## Jouer

Ouvre le launcher, puis **Jouer**. L'adresse du serveur est affichée sur l'accueil (bouton copier)
si tu dois te connecter à la main depuis nanos world.

---

# Code du launcher (developpement)

Petite fenêtre Windows (480 × 300) qui prépare et lance **Vinheim RP** sur nanos world. Pas de compte, pas de pages :
le launcher met la carte à jour, vérifie que tout est prêt, puis lance le jeu connecté au serveur.
Electron + electron-vite + React + TypeScript strict.

## Les 3 états

Décidés par `computeView` (`src/shared/status.ts`), affichés par `src/renderer/src/App.tsx` :

1. **Mise à jour** : la carte se télécharge (barre, vitesse, temps restant, Pause / Reprendre) ou se vérifie. JOUER reste grisé.
2. **Prêt** : carte complète et vérifiée, nanos world installé, Steam ouvert → bouton **JOUER**
   (`steam://run/<appid>//+connect {ip}:{port}`, voir `CONNECT_ARGS` dans `src/shared/contracts.ts`).
3. **Problème** : la cause en mots simples et un seul bouton pour la régler (INSTALLER nanos world, OUVRIR STEAM, ou RÉESSAYER).

**Boost FPS** (touche B, fenêtre prête) : baisse les réglages graphiques de nanos world dans `GameUserSettings.ini` avant le
lancement, garde ceux du joueur dans `boost.json` et les remet quand il le coupe (`src/main/services/BoostService.ts`).

Bouton secondaire : **Vérifier les fichiers**
(sha256 de toute la carte, réparation automatique). Le pied de fenêtre montre l'état du serveur et la version de la carte.

Statut du serveur (`queryStatus`, `src/shared/serverHealth.ts`) : à chaque ronde (toutes les 20 s), requête A2S renvoyée
toutes les 0,7 s, requête sur `127.0.0.1` et flux du panel **en parallèle** ; « hors ligne » seulement après 3 rondes
ratées d'affilée ou 90 s sans réponse. Chaque bascule est notée dans `logs/launcher.log`.

## Pages internes

Tout ce qui concerne le joueur se lit et se fait dans le launcher ; le site garde la présentation, la boutique et les panels.

- **Actualités** et **Patch Notes** : panel > Actus et launcher. Une actu avec l’étiquette `Patch Notes` va dans la page Patch Notes ; son texte se découpe avec des lignes `Nouveau`, `Amélioré`, `Corrigé`, puis une ligne `- ...` par changement.
- **Règlement** et **Lore** : `/api/public/contenu` du site, gardés sur le disque ; sans site, la copie livrée (`src/shared/textes.json`).
- **Boutique** : offres, prix et images de la Vitrine du panel (`/api/launcher/shop`), relus toutes les minutes ; page masquée dans le panel = pas d’onglet. Le paiement s’ouvre dans le navigateur.
- **Mon espace** : comptes à relier, candidature (QCM, test micro, dossier), suivi, puis personnage, clan, achats, compte. C’est le site qui vérifie tout.
- **Aide** : ce qui bloque sur le PC, questions fréquentes, signalement au staff.

Un joueur pas encore whitelisté voit **CANDIDATER** au lieu de JOUER, et la carte ne se télécharge qu’une fois son écrit validé. Une carte déjà installée se met toujours à jour. Logique : `src/shared/pages.ts` ; appels au site : `src/main/pages.ts` ; écrans : `src/renderer/src/pages/`.

## Développement

```powershell
cd D:\VikingRP\8.Launcher
npm.cmd install
npm.cmd run dev
```

`npm.cmd run typecheck` · `npm.cmd run lint` · `npm.cmd test` · `npm.cmd run build` · `npm.cmd run package` (installateur NSIS dans `dist/`).

Copier `.env.example` en `.env` pour l'adresse du serveur et du panel. En dev seulement : `VINHEIM_PREVIEW=update|scan|ready|problem|disk`
(aperçu d'un état), `VINHEIM_CAPTURE=chemin.png` (capture de la fenêtre), `VINHEIM_GAME_FOLDER` (dossier de test à la place de nanos world).

## Publier une version

Monter `version` dans `package.json`, puis :

```powershell
powershell -ExecutionPolicy Bypass -File scripts\Publier-Version.ps1
```

Le script construit l'installateur et crée la GitHub Release (`Setup.exe`, `.blockmap`, `latest.yml`) sur `Yvss91/vinheim-launcher`.
Il y ajoute `Vinheim-Launcher-Setup.exe` (même fichier, nom fixe) : le bouton de téléchargement du site pointe sur
`https://github.com/Yvss91/vinheim-launcher/releases/latest/download/Vinheim-Launcher-Setup.exe`, donc toujours la
dernière version. Les launchers déjà installés lisent `latest.yml` de la dernière release et se mettent à jour seuls.
Rien à changer sur le site ni sur le VPS à chaque version.
Les launchers installés la trouvent seuls (`electron-updater`, `LauncherUpdateService`) au démarrage puis toutes les 4 h,
la téléchargent en fond et l'installent à la fermeture.

## Carte (Cloudflare R2)

Téléchargée dans `<nanos world>/Assets` par `MapService` (`src/main/services/MapService.ts`).

- **Manifeste** : `DEFAULT_MAP_MANIFEST_URL` dans `src/shared/contracts.ts` (bucket R2 public), surchargeable par
  `VINHEIM_MAP_MANIFEST_URL` au build. Manifeste absent (404) = pas de carte publiée, JOUER reste possible.
- Format (`src/shared/map.ts`) :

  ```json
  { "version": "4", "name": "VinlandHiver", "baseUrl": "https://…",
    "files": [ { "path": "Assets/vinheim-map/Content/Map.umap", "size": 123456, "sha256": "<64 hex>" } ] }
  ```

  `path` obligatoirement sous `Assets/` ; `url` par fichier possible à la place de `baseUrl`.
- Chaque fichier est écrit en `.part`, son sha256 vérifié, puis remplacé. Une nouvelle version ne retélécharge que les fichiers changés
  (suivi dans `%APPDATA%/vinheim-launcher/map-state.json`). Juste avant JOUER, contrôle rapide (taille + date) de tous les fichiers.

## Adresse du serveur

Lue sur le panel du bot (`CommunityService`, flux public `GET {panel}/api/public/launcher`, gardé en cache disque), sinon
celle figée au build (`VINHEIM_SERVER_HOST` / `_PORT` / `_QUERY_PORT`). Sur le PC qui héberge le serveur, si l'IP publique
ne répond pas mais qu'un serveur répond sur `127.0.0.1`, le launcher l'utilise (`queryStatus`, `src/main/index.ts`).

## Sécurité

`contextIsolation`, sandbox, CSP, liste blanche IPC (`src/preload/index.ts`) ; seuls les liens Discord, du panel et du site
s'ouvrent dans le navigateur ; l'adresse du serveur est validée par zod (aucun caractère de shell).
