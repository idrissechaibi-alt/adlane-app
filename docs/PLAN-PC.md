# Plan : moteur sur le PC, affichage sur le téléphone

Dossier de reprise pour la session Claude ouverte sur le PC de l'utilisateur (rédigé le 23/12/2026).
Lire d'abord `AGENTS.md`. Répondre en français, simplement ; questions en cartes cliquables, recommandation en premier.

## But

Le PC fait tout (analyse, paris, règlement, apprentissage, alertes). Le téléphone affiche et envoie les saisies. Il ne
prend le relais que si le PC est inaccessible. Omniroute tourne sur le PC ; celui du téléphone reste en secours.

## Règles

- Une seule session modifie le code à la fois.
- Tout ce qui arrive sur `main` hors `data/`, `scripts/`, `server/` et `*.md` part sur le téléphone (mise à jour OTA).
- Jamais de clé dans le chat, un commit ou un journal. Le dépôt est lisible publiquement.
- Ne rien supprimer de `data/full-backup` ni réécrire l'historique git : c'est la seule trace des anciens paris.
- Ne pas contourner le blocage de FotMob.
- Chaque phase se termine par une vérification montrée à l'utilisateur ; attendre son accord avant la suivante.
- `AGENTS.md` dit encore « le serveur ne fait que COLLECTER » (choix du 20/10). À mettre à jour au passage en phase 2,
  pas avant.

## Constats mesurés

Refaire les chiffres : `git fetch --unshallow` (si clone superficiel) puis
`python3 scripts/analyse-paris/recuperer.py --out ../paris-recuperes.json` (environ 25 s).

| Mesure | Résultat |
|---|---|
| Paris retrouvés | 96 830, du 10/10 au 21/12, dont 81 677 d'avant le 05/12 |
| Réel, réglés | 1 289 : annoncé 64,7 %, obtenu 57,2 % (écart −7,5 points, IC95 −10,5 à −4,6) |
| Fictif, réglés | 85 621 : annoncé 65,8 %, obtenu 65,0 % |
| Rendement aux cotes saisies | 212 paris : −2,5 % (IC95 −15,8 à +11,2) : pas concluant |

- Le fichier des paris de la dernière sauvegarde ne commence qu'au 05/12 : l'historique antérieur a disparu du téléphone.
- Cause probable, NON prouvée : `readInPlayProposals()` (`src/core/learnStore.ts`) renvoie `[]` si la lecture ou le JSON
  échoue ; l'écriture suivante remplace alors tout le fichier.
- `syncFullBackupToGitHub()` (`src/core/gitAutoSync.ts`) abandonne après 120 s et n'écrit le manifeste que si tout est
  passé : le dernier date du 19/12. Une modification au début du fichier décale en plus tous les morceaux suivants.
- Des tours du téléphone sont restés bloqués 10 h et 7 h 30 (20 et 21/12, `health.abortedTicks` de `app-adlane-data.json`).
- La probabilité affichée ignore la cote du marché : dans `inPlayCombos.ts`, `oddsOf()` lit bet365 seulement pour la cote,
  puis les paris sont triés par `prob × cote`, ce qui favorise ceux où le modèle s'écarte le plus du marché.
- Sur 139 paris réglés avec une cote de référence (`@ref_odds_comparisons`), l'erreur de Brier est de 0,266 pour le
  modèle et 0,243 pour le marché (marge supposée de 6 %). Petit échantillon.

## Ce qui est fourni

**Données de l'app** : `data/recuperation/adlane-2026-12-23.zip`, 236 fichiers, même organisation que `data/full-backup`
(`files/`, `storage/`) : les 96 830 paris, puis la meilleure version connue de chaque autre fichier (relevés,
apprentissage, cotes saisies, bilans) et `app-adlane-data.json`. `dates.json` donne la date de chaque version. Une clé
`storage/_xxx` correspond à `@xxx` dans l'app. À refaire :
`python3 scripts/analyse-paris/recuperer.py --tout <fichier.zip>`.
Manque : ce que le téléphone a produit depuis sa dernière sauvegarde (nuit du 21 au 22/12), encore seulement sur lui.

**Clés de l'app** : l'utilisateur ne sait plus avec quels comptes il les a créées. Ne pas lui demander de les recréer
avant d'avoir vérifié, dans l'ordre :
1. Le PC en a probablement déjà : `%USERPROFILE%\adlane-server\secrets.json` et la base des réglages dans `data\`
   (importées à l'installation du serveur en octobre). Lister seulement les NOMS et dire si chaque valeur est présente.
2. S'il en manque : app > Paramètres > Sauvegarde & IA > CONFIGURER LE SERVEUR PC > Envoyer la configuration. Le texte
   contient toutes les clés saisies dans l'app (API foot, Telegram, GitHub, Gemini, Groq, OpenRouter, Cerebras,
   Omniroute). L'enregistrer dans un fichier du PC, puis `node server/dist/server.js --import-config <fichier>`, puis
   supprimer ce fichier. Ne pas le faire coller dans la conversation, malgré ce que dit le message de l'app.
3. Tester chaque clé par un appel léger et donner la liste : marche / refusée / quota.

**Comptes connectés dans Omniroute** : ils ne sont PAS dans l'export de l'app, mais dans le dossier de données d'Omniroute
sur le téléphone (Termux, normalement `~/.omniroute`).
- Le plus simple d'abord : laisser Omniroute sur le téléphone et l'appeler depuis le PC par Tailscale. Rien à déplacer.
- Pour le déplacer : l'export « Export All » ne contient pas les identifiants, et la base est chiffrée avec une clé propre
  à chaque installation (https://github.com/cheaper-inference/OmniRoute/issues/8897). Arrêter Omniroute, puis copier TOUT
  le dossier (base, fichiers `-wal`/`-shm`, `server.env` ou `.env`) vers `%APPDATA%\omniroute`, même version des deux
  côtés. Non testé. Garder l'original : deux copies du même compte OAuth peuvent se déconnecter l'une l'autre.

## Suivi en direct

- Boucle dans le serveur, pas dans la conversation Claude : celle-ci ne peut pas surveiller des matchs en continu.
- Toutes les sources gratuites déjà codées sont dans `src/api/footballDataAPIs/liveDataHub.ts` (ESPN, 365Scores, LiveScore,
  SofaScore, Match en direct…). Sites en plus : `sites.json`, voir `server/README.md`.
- Edge ou le navigateur intégré servent à trouver et vérifier une source, ou à lire une page qui l'autorise. Si un site
  refuse les robots (FotMob aujourd'hui), ne pas contourner, y compris en passant par le navigateur de l'utilisateur.
- Ne jamais poser de pari ni automatiser un compte de bookmaker.
- Mesurer d'abord le retard réel de chaque source (heure du but reçu selon la source) et interroger seulement les matchs
  en fenêtre d'analyse, à la cadence que la source accepte. Annoncer le retard mesuré, pas « à la seconde ».

## Phase 0 : protéger les données

1. Décompresser l'archive sur le PC (hors dépôt), avec une seconde copie. Après la réparation de la sauvegarde, récupérer
   ce qui manque encore du téléphone et fusionner par identifiant.
2. `learnStore.ts` : distinguer « fichier absent » de « fichier illisible ». Illisible : ne jamais écrire par-dessus.
   Écrire dans un fichier temporaire puis remplacer, en gardant la version précédente. Même règle pour les autres fichiers.
3. Sauvegarde : découper les paris par jour, pour ne renvoyer que les jours modifiés.
4. Ne réinjecter l'historique dans l'apprentissage qu'après avoir mesuré l'effet sur la calibration. Exclure ces paris
   de `comboTrainer` : l'utilisateur a refusé tout rattrapage sur l'historique pour les combinés.

Fini quand : un test montre qu'un fichier illisible n'est pas écrasé, et qu'une sauvegarde complète aboutit avec un
manifeste du jour.

## Phase 1 : moteur sur le PC, en silence

- L'ancien moteur PC existe : `git show d1cb3393a3d:server/main.ts` (et `cc407897c8d` pour la reprise des données). Il a
  été remplacé par la collecte seule dans `81d862f0369`. Repartir de là en gardant la collecte actuelle.
- Vérifié le 23/12 : le moteur actuel (`src/core/backgroundTasks.ts`) se construit avec `server/build.mjs` et démarre sous
  Node avec une base vide. NON vérifié : un vrai tour de paris, un règlement, Windows.
- Omniroute : `npm install -g omniroute`, tableau de bord sur `http://localhost:20128`. Comptes : voir « Ce qui est
  fourni ». Prévoir un démarrage avec Windows (tâche planifiée, comme `adlane-serveur`).
- Mode silencieux : dossier de données séparé, aucune alerte Telegram, aucune écriture dans `data/full-backup`.
- Quota API-Football : le PC et le téléphone partagent les mêmes clés. Vérifier la consommation pendant la comparaison.
- Remplacer le gros fichier JSON des paris par SQLite côté PC (`node:sqlite` est déjà utilisé par les remplacements Node).

Fini quand : sur deux week-ends au moins, même match, même minute et mêmes données donnent les mêmes probabilités, et
chaque écart est expliqué.

## Phase 2 : le PC devient le maître

- Liaison directe par Tailscale (gratuit pour un particulier ; mode « Run unattended » sous Windows). GitHub en secours.
  Le serveur n'écoute que sur le réseau Tailscale, avec un jeton.
- Le téléphone lit les résultats du PC et lui envoie les saisies : `src/core/serverLink.ts` et `server/inbox.ts` le font
  déjà par GitHub. `phoneShouldStandBy()` renvoie toujours `false` : c'est l'interrupteur.
- Alertes Telegram envoyées par le PC seulement.

## Phase 3 : relais du téléphone

- Le téléphone prend la main après 5 min sans signal, ni par Tailscale ni par le battement de cœur GitHub (aujourd'hui :
  envoi toutes les 5 min, seuil `SERVER_ALIVE_MS` de 20 min ; les deux sont à resserrer). Une coupure de Tailscale seule
  ne doit jamais déclencher deux moteurs.
- Au retour du PC : le téléphone rend la main et transmet ses paris, fusionnés par identifiant (`id` est déjà stable :
  match, minute, marché, sélection).
- Limite à dire à l'utilisateur : Android endort les apps, le relais peut tarder écran verrouillé.

À tester : PC coupé, internet du PC coupé, Tailscale coupé seul, retour du PC en plein match. Aucun doublon.

## Phase 4 : rendement (indépendante, peut démarrer après la phase 0)

1. Calibration propre au réel. Essai hors échantillon (première moitié pour régler, seconde pour tester) :
   surestimation de 10,1 à 5,3 points, Brier de 0,259 à 0,252.
2. Mélanger la probabilité du modèle et celle du marché (cote sans marge), avec un poids appris et non fixé à la main.
   À étudier aussi : partir des cotes d'avant-match pour les buts attendus (https://arxiv.org/abs/2605.16066).
3. Plus de vraies cotes : tester 5DollarFootballAPI (annonce bet365 en direct sur les 5 grands championnats, corners et
   cartons, 60 requêtes/h gratuites). Affirmations du site, non testées. L'utilisateur crée la clé.
4. Ne garder que les paris dont l'avantage tient après ces corrections. Tirs cadrés par joueur : fictif seulement
   (réel : 33 % obtenu pour 64 % annoncé, sur 15 paris).
5. Chaque changement tourne d'abord en fictif ; juger sur Brier et rendement aux vraies cotes, avec intervalle.

Ne jamais promettre un gain : aucun avantage sur le marché n'est démontré à ce jour.
