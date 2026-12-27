# Serveur PC de l'app adlane (collecte et pronos)

Tourne en continu sur un PC Windows allumé et **collecte** : stats de chaque match en direct minute par minute (matchs
réels des 5 grands championnats et de la Ligue des champions chaque minute, les autres toutes les 5 min), avec les
marqueurs avancés (xG, touches dans la surface, momentum…), et le résultat final de chaque match terminé. Il publie le
tout toutes les 2 min dans `data/server/live/<jour UTC>/` ; le téléphone le rapatrie à chacun de ses réveils (même app
fermée, `src/core/serverFeed.ts`).

Il lance aussi les **pronos** (`pronos.mjs`), les publie dans
`data/server/pronos/<jour>.json`, vérifie les résultats, envoie les alertes Telegram des paris réels et le bilan de 23h30.
Le **téléphone affiche** ces paris (`src/core/pcPicks.ts`). Les mêmes données sont visibles sur le PC, dans l'app desktop
(`bureau.mjs`, http://127.0.0.1:4173).

**Depuis le 27/12 (choix de l’utilisateur) : Claude ne fait plus aucun prono ni aucune analyse.** La formule de l’app calcule seule, en réel comme en fictif, avec une correction par marché apprise sur tous les paris réglés (`apprendreCorrection`, mémoire commune, dès 200 résultats). `freellm.mjs` interroge à tour de rôle les modèles de FreeLLMAPI (ouvert sur le PC, clé dans `%USERPROFILE%\adlane-server\freellm.key`) pour le Scouting et pour les rapports d’après-match, rangés dans les fiches des équipes (`lectures`). FreeLLM ne calcule aucun pourcentage ; s’il ne répond pas, les pronos continuent. Les passages plus bas qui disent « Claude reçoit / lit » décrivent l’ancien fonctionnement.

Le serveur garde aussi sur le PC une archive quotidienne de toutes les données de l'app (copie de la sauvegarde du
téléphone + collecte).

## Installation (une fois)

1. Dans l'app : **Paramètres → Sauvegarde & IA → « CONFIGURER LE SERVEUR PC » → Envoyer la configuration**, et
   envoie-toi le texte (il contient tes clés : à ne partager avec personne).
2. Sur le PC, ouvre **PowerShell** et lance :

   ```powershell
   irm https://raw.githubusercontent.com/idrissechaibi-alt/adlane-app/main/server/bootstrap.ps1 | iex
   ```

   Le script installe Git et Node.js si besoin, récupère le code dans `%USERPROFILE%\adlane-app`, te demande de coller
   la configuration, crée la tâche planifiée **adlane-serveur** (démarre avec ta session Windows, relance automatique),
   désactive la mise en veille sur secteur et lance le serveur.

## Au quotidien

- Journal : `%USERPROFILE%\adlane-server\logs\` (`serveur-AAAA-MM-JJ.log` et `lanceur.log`).
- Données : `%USERPROFILE%\adlane-server\data\` ; clés : `%USERPROFILE%\adlane-server\secrets.json`.
- Mises à jour : toutes les 30 min, le serveur regarde si du nouveau code a été publié ; si oui, il s'arrête et le
  lanceur (`run-server.mjs`) récupère le code, reconstruit et relance.
- Arrêter / relancer : Planificateur de tâches → adlane-serveur, ou `Stop-ScheduledTask adlane-serveur` /
  `Start-ScheduledTask adlane-serveur`.

## Fonctionnement technique

`build.mjs` assemble `main.ts`, `collector.ts` et les sources de `src/` avec esbuild ; les modules du téléphone sont
remplacés par des équivalents Node (`shims/`) : fichiers (expo-file-system), clés (expo-secure-store → secrets.json),
base SQLite (node:sqlite), notifications (journal ; les alertes passent par Telegram).

Test sans installer : `cd server && npm install && node build.mjs && node dist/server.js --once` (un passage de collecte).

## Icône du bureau et sauvegardes sur le PC

- **adlane serveur** (bureau) : état du serveur (en marche / arrêté), dernières lignes du journal, et boutons pour le
  relancer, faire une sauvegarde tout de suite, ouvrir les sauvegardes ou le journal.
- **Sauvegardes locales** : une archive .zip par jour de toutes les données (copie de la sauvegarde du téléphone :
  apprentissage, paris, motifs, cotes saisies ; et collecte du serveur), dans
  `%USERPROFILE%\adlane-server\sauvegardes`, 30 jours gardés. Les clés n'y sont pas (elles restent dans `secrets.json`).
  La copie du téléphone est dans le dossier `copie-telephone` de chaque archive.

## Lire des sites web (module de collecte)

Le serveur peut lire des sites que tu déclares dans `%USERPROFILE%\adlane-server\sites.json` (modèle :
`server/sites.example.json`). Chaque site est relevé toutes les 30 s (`"every"` pour espacer), seuls les changements sont
gardés, et le tout est envoyé au téléphone toutes les 60 s (`data/server/web/<id>/…`, lu par
`src/core/serverFeed.ts` → `readWebFeed(id)`). Les adresses des sites ne sont jamais publiées : seulement l'identifiant et
les valeurs lues. Les relevés de plus de 3 jours sont retirés du dépôt.

SofaScore et Match en direct ne passent PAS par ce module : ce sont deux sources de plus du hub de données du serveur
(`src/api/footballDataAPIs/liveDataHub.ts`, serveur seulement), au même titre que LiveScore ou FotMob. Un match déjà connu
d'une autre source n'est jamais compté deux fois ; elles ajoutent un vote au score, complètent les statistiques et font
apparaître des matchs que les autres ne voient pas (+23 matchs en direct avec SofaScore, +9 avec Match en direct lors du
test). SofaScore est lu avec `curl.exe` (présent sur Windows), qui s'annonce honnêtement : le client réseau de Node est
refusé par SofaScore, curl non.

`sites.json` sur le PC ajoute des sites à ce module (`"enabled": false` pour en retirer un ; `server/sites.default.json`
liste ceux livrés avec le code, vide pour l'instant). Avec `"key"`, un flux d'éléments identifiés n'envoie que les
changements ; le téléphone en tient l'état courant à jour (`readWebState(id)`).

Pour chaque site : `url`, `format` (`json`, `html` ou `text`) et ce qu'il faut en extraire :
- json : `items` = chemin vers la liste (`"events"`), `fields` = nom → chemin relatif (`"odds.home"`) ;
- html : `items` = sélecteur CSS de chaque ligne, `fields` = nom → `"sélecteur"` (texte) ou `"sélecteur@attribut"` ;
- text : `regex` à groupes nommés.

**Limite volontaire** : si un site refuse la lecture (403, 429, captcha, « accès refusé », blocage par pays), le module
s'arrête pour ce site et réessaie plus tard (5 min, puis jusqu'à 1 h). Il ne contourne rien : pas de VPN, de proxy,
d'imitation de navigateur ni de connexion à un compte.

Le dépôt GitHub est public : tout ce que le serveur y publie est lisible par n'importe qui.

## Suivi des matchs toutes les 30 secondes

Tout match qui a des statistiques est relu toutes les 30 s (`collector.ts`) ; chaque changement est gardé dans
`%USERPROFILE%\adlane-server\direct\<jour>.jsonl`. `pronos.mjs` recalcule à chaque tour et rappelle Claude à la 20e, à la 60e, et dès
qu'il se passe quelque chose (but, rouge, domination) : 5 min d'écart, 4 paris au plus par match, un seul par type de pari (matchs réels depuis le 26/12 : sans plafond, voir `permisReel`).

Domination récente (25/12) : la possession des 10 à 20 dernières minutes entre dans le calcul des buts et des corners par équipe
(`possRecente`, coefficients appris sur nos propres matchs). L'idée vient d'une étude des données ouvertes StatsBomb, réservées à un
usage non commercial : à revoir avec eux avant toute vente de l'app. Leurs données ne sont jamais dans ce dépôt.
Corners (26/12) : la dispersion mesurée (matchs à très peu ou beaucoup de corners) et les habitudes de corners des deux équipes sont de
nouveau dans le calcul. Matchs jamais vus depuis le 8/12, paris annoncés entre 62 et 67 % : corners par équipe 62,4 → 64,3 % de réussite,
total 63,8 → 64,1 %. Compteur encore à 0 après la pause : aucun pari corners, la source ne les compte pas.

Statistiques : tirs, corners, cartons, fautes, possession, complétés par tout ce que publie 365Scores pour le match (jusqu'à 45 :
xG, attaques, tirs dans la surface, grosses occasions…, champ `more`). FotMob refuse les robots (403) : ce blocage n'est pas contourné.

## Schémas avant un but

`schemas.mjs`, une fois par jour : variation de chaque statistique sur 10 minutes (seule ou à deux), comparée à ce qui arrive
d'habitude à la même minute et au même score. Un schéma n'est gardé que s'il se confirme sur des matchs jamais vus. En direct, chaque
relevé de 30 s est comparé aux schémas confirmés (`pronos/schemas-direct.jsonl`) ; Claude les reçoit, et un schéma net lui fait
réanalyser le match.

`joueurs.mjs` : statistiques par joueur des grands matchs (5 championnats et Ligue des champions, 365Scores, sans clé). Historique dans
`<adlane-server>/joueurs/matchs.jsonl` (joueurs, tirs minute par minute, remplacements), complété chaque heure ; en direct, relu toutes
les 30 s (`joueurs/direct/`). La valeur de chaque joueur et équipe est apprise match après match, sans jamais regarder le futur ; elle donne
les buts encore attendus selon les joueurs présents, et la chance de chacun de marquer ou de cadrer. Chargement : `--historique <date>`.

Chaque fiche garde aussi centres, passes, dribbles, duels, passes vers le dernier tiers, tirs dans la surface et statistiques d'équipe (les
touches dans la surface par joueur n'existent pas chez 365Scores). Claude reçoit pour chaque grand match les actions des joueurs dangereux,
les tendances des deux équipes (10 derniers matchs) et ce qui a suivi les 300 situations passées les plus semblables. Étude du 23/12 sur
1 902 matchs : seules les tendances de cartons (équipes et arbitre) se confirment, elles seules entrent dans le calcul (`tendanceCartons`).

Matchs du réel, toutes les 30 s : 365Scores (46 statistiques d'équipe, 44 par joueur, tirs avec position, temps de jeu effectif), ESPN
(`fil.mjs` : actions avec heure et position, 28 statistiques d'équipe, 14 par joueur) et LiveScore (17 statistiques, notes des joueurs). Tout est
gardé dans `joueurs/direct/` ; Claude reçoit la variation des 10 dernières minutes. SofaScore, FotMob et MatchEnDirect refusent les robots :
on ne les contourne pas. `tout.mjs`, une fois par jour : toutes ces statistiques et les habitudes des équipes et des joueurs sont apprises
ensemble ; elles corrigent les buts attendus seulement si c'est plus juste sur des matchs jamais vus (`joueurs/tout.json`). Au 23/12 :
244 signaux, gain positif mais pas prouvé (z 0,7 sur 318 matchs), donc pas encore adopté.

`rythme.mjs` : à chaque relevé (30 s), tirs et corners des 2, 4 et 6 dernières minutes comparés au rythme propre de l'équipe : poussée, match
qui s'emballe, domination qui change de camp, coup d'arrêt. Journal `pronos/rythme-direct.jsonl` ; un changement relance Claude (tous sur le
réel, seulement la bascule ailleurs, pour ne pas épuiser l'abonnement). Mesure du 23/12 (1 896 matchs, 759 jamais vus) : aucun n'annonce de
but au-delà du total des tirs ; la bascule est à suivre (17,8 % contre 14,0 %, z 1,3). Claude voit ces chiffres. Remesuré chaque jour.

Planning et Scouting (`matin.ts`) : planning du jour après 1 h du matin (`data/server/planning.json`), analyse de chaque match par
Claude dès 7 h puis avis d'avant-match à la composition officielle (`data/server/scouting.json`). Le téléphone ne fait qu'afficher.

Règles des paris (choix du 23/12, `calculerRegles`, état dans `pronos/regles.json`) : fictif de 62 à 67 % (cote 1,50 au moins ; 55 % avant le
25/12), Claude d'accord à 60 % au moins, le plus sûr d'abord, sans quota : aucun pari plutôt qu'un pari moyen ; tous les marchés ; réel à 60 % au moins et cote 1,40 au moins, puis 1,50 quand les paris fictifs les plus sûrs (62 % et plus) dépassent 65 % sur 200.
Un marché dont le fictif réussit nettement moins qu'annoncé est coupé en réel et revient seul. Tirs cadrés d'un joueur : fictif d'abord,
réel après 200 résultats fiables. Buteur : fictif seulement, un par match, à partir de 25 % de chances.

## Entraînement fictif non-stop

Le calcul parie seul (sans Claude) sur chaque match suivi qui n'est pas « réel » : deux moments par match (10e à 80e), un pari à
chaque fois, dans la limite des 4 par match. Règlement toutes les 15 min, calcul réappris chaque heure, probabilités corrigées sur ses
propres résultats dès 200 paris réglés. Mesuré sur 8 344 paris passés : 67,9 % annoncés, 67,7 % obtenus.

## Qui décide (26/12)

- Réel : la formule seule, puis la correction apprise et 20 % de cotes ; 60 % au moins et cote 1,40 (1,50 après bascule).
- Fictif : agent autonome, sans Claude : calcul réappris chaque heure, laboratoire quotidien, 5 à 6 moments par match, 4 paris au plus.

## Agent des cotes (`cotes-agent.mjs`)

Programme autonome, sans Claude, lancé par le serveur : toutes les 30 s il lit les cotes publiques des matchs suivis et les écrit
dans `<adlane-server>/cotes/agent/` (`dernieres.json` pour les pronos, un journal par jour). Lecture seule : aucun compte, aucun
pari. Les sites sont dans `<adlane-server>/cotes-agent.json` (hors dépôt) ; un site qui refuse les robots est laissé tranquille.
La marge est retirée, les sites sont comparés, et la probabilité finale suit à 20 % les cotes, à 80 % la nôtre
(choix de l'utilisateur, 26/12 ; 90 % avant). Rejoué sur 151 matchs réglés : réussite des paris inchangée, erreur 0,2096 → 0,2129. Chaque règlement refait la comparaison ;
une famille de marchés où les cotes se trompent nettement plus que nous n'est plus corrigée par elles.

Mouvements de cotes (`signaux-cotes.mjs`, test en fictif seulement) : règles fixes, sans apprentissage. Chaque pari fictif note si sa
cote monte, baisse, s'enchaîne (3 pas) ou est retirée ; aucun pari n'est changé. Le bilan avec et sans la règle est dans
`<adlane-server>/pronos/signaux-cotes.json` et dans le journal des pronos. Rien ne passe au réel sans l'accord de l'utilisateur.

Radar Cotes (`radar.mjs`, 24/12, réel et fictif à la demande de l'utilisateur) : lit le fichier local que l'app Radar écrit toutes les
10 s. Claude reçoit les pics de cotes, la pression des 5 dernières minutes et le schéma de but s'il est confirmé ; les totaux que l'agent
n'a pas, 1re mi-temps comprise, corrigent nos probabilités. Radar fermé ou relevé de plus d'une minute : les pronos font sans.
Depuis le 24/12 au soir (« utilise tout ») : aussi victoire, les deux marquent et buts par équipe du Radar, ses stats depuis le début, le
sens des cotes de l'agent, et l'avis d'avant-match / l'analyse du matin (grands matchs). Claude ne sert qu'aux matchs réels, bilans compris, et jamais deux fois pour la même question (26/12).

Patterns propres à une équipe ou à un joueur (`signatures.mjs`, 24/12, grands championnats) : recherchés chaque jour. Un type d'habitude n'est
gardé que s'il prédit mieux que la moyenne sur les 30 % de matchs les plus récents, jamais vus (14 sur 35 au premier passage). Claude les lit.

Matchs d'avant nos relevés (`passe.mjs`, 25/12) : 25 000 matchs du 1er janvier au 18 octobre 2026 (ESPN), téléchargés une seule fois dans
`<adlane-server>/passe.jsonl` (`node passe.mjs --telecharger`). Ils donnent la forme des équipes (buts, tirs cadrés, cartons) dès le premier match
suivi. Sur 3 850 matchs jamais vus : cartons sûrs réussis 62,1 → 64,4 %, buts un peu plus justes, corners inchangés. Sans le fichier, l'app marche
comme avant. football-data.co.uk n'est pas utilisé : il interdit les robots et l'entraînement.

Fiches complètes (25/12) : `tableau.mjs` lit pour TOUS les matchs suivis la fiche 365Scores (équipes, joueurs, tirs, faits), plus ESPN,
LiveScore (`fil.mjs`) et le site officiel (`officiels.mjs` : Premier League, compétitions UEFA) quand ils suivent le match. Une source sans
rien est réinterrogée 10 min plus tard, une source qui refuse est laissée 30 min. Aucun blocage n'est contourné.


Moment des paris (26/12) : chaque pari réglé porte `bascule` (passage du match qui l'a fait gagner ou perdre, `basculeDe` dans `pronos.mjs`). Claude le lit dans le bilan de
chaque match. 36 recalibrages automatiques (marché × moment) sont mesurés à chaque résultat ; un seul sert s'il est prouvé (`juger`, `bilans.mjs`).

Résultats (26/12) : score final cherché dès 2 min après la fin (`finMatch.ts`), écrit dans `<adlane-server>/finals/<jour>.jsonl` et paris réglés dans la minute,
sans attendre GitHub. Un match perdu par nos sources avant la 80e est cherché après sa fin, sans inventer ses corners ni ses cartons.

Fiches équipes et joueurs (`fiches.mjs`, 26/12) : à la fin de chaque match, `tableau.mjs` range ses tendances dans `<adlane-server>/fiches/reel/equipes/<équipe>.json`
et `fiches/reel/joueurs/<équipe>/<joueur>.json` (grands championnats ; les autres dans `fiches/autres`) (40 derniers matchs : totaux, quart d'heure par quart d'heure, 1re mi-temps des joueurs). Claude les lit dès deux
matchs, jamais ceux du jour : fiche entière en réel, résumé en fictif. `node server/fiches.mjs --rattraper` range tout l'historique ; `--voir "Arsenal"` montre ce que Claude lit.

Le tableau de chaque match (`tableau.mjs`, 24/12, réel et fictif) : une ligne toutes les 30 s dans `<adlane-server>/tableaux/<jour>/<match>.jsonl`,
avec toutes les statistiques de toutes les sources, les vraies cotes et, pour un grand match, chaque joueur. Seul ce qui change est écrit, rien
n'est perdu. C'est un programme à part lancé par le serveur ; lui seul interroge les fournisseurs pour les grands matchs. Claude lit ce tableau
(les lignes anciennes sont regroupées s'il est trop long) avec les archives des équipes et les habitudes des joueurs.
`node server/tableau.mjs --voir "Arsenal"` montre ce qu'il lit.

Le match entier (`dossier.mjs`, 24/12) : quand le tableau manque ou commence en cours de match, Claude reçoit aussi le film par tranches de 5 minutes. Pour un grand match (réel), il
reçoit tout : statistiques d'équipe (365Scores, ESPN, LiveScore), chaque joueur, chaque tir, chaque fait, et toutes les cotes du moment.
Match réel : aucune limite (choix de l'utilisateur,
24/12). Claude lit chaque valeur de chaque relevé, seul dans son appel, et revient à chaque changement ; le tableau n'est regroupé que si Claude
refuse un texte trop long. Autres matchs : 5 min d'écart et 6 passages au plus.

Situations qui se répètent (`situations.mjs`, une recherche par jour) : « tant de tirs, corners, attaques ou fautes en 3, 5 ou 10
minutes » → but, corners, carton, fautes ou tirs cadrés ensuite ; gardées seulement si elles se confirment sur des matchs jamais regardés.
Grands matchs : aussi centres, têtes, contre-attaques, tirs de près, après corner ou coup de pied arrêté, fautes près du but.

Formules (`formules.mjs`, 24/12, une recherche par jour, grands matchs) : toutes les séquences et toutes les habitudes pesées ensemble pour
prévoir buts, corners, cartons, fautes et tirs cadrés de chaque équipe, dans les 10 minutes et d'ici la fin. Contrôle en avançant dans le
temps sur environ 940 matchs jamais vus ; utilisée seulement si z ≥ 2,5. Un signal fort fait revenir Claude (`pronos/formules-direct.jsonl`).
Paris de buts (`QUESTIONS`) : une formule par question (encore 1 ou 2 buts avant la pause ou dans le match, retour au score, prochain but,
cette équipe marque encore, victoire), comparée à un calcul qui connaît déjà score, minute, tirs, xG et rouges ; seul le prochain but passe (z 2,7).
Les buts d'une équipe d'ici la fin passent aussi depuis que l'xG de chaque tir est suivi (z 2,7).
Total 1re mi-temps des grands matchs (`MT_GRANDS`) : le calcul suit aussi les occasions et les joueurs, comme le total du match.
Le repère du calcul n'est pas modifié. `fil.jsonl` porte `o: 2` : positions ramenées à une seule échelle (la source a changé en août 2026).

## App desktop (`server/desktop`)

La même app que le téléphone (`App.tsx` et `src/`, sans l'onglet Bilan) dans une fenêtre Windows, icône « adlane ».
Ses données viennent de la sauvegarde du téléphone, relue toutes les 10 min, et des paris du PC. Elle ne fait que lire :
ce qu'on y saisit (cote, pari) reste sur le PC et n'arrive pas sur le téléphone.
Installation : `cd server/desktop && npm install --legacy-peer-deps && node node_modules/electron/install.js && node build.mjs --installer`
(copie dans `%USERPROFILE%\adlane-server\bureau`). Ensuite le serveur la reconstruit à chaque mise à jour du code.

## Bilan de chaque match

`bilans.mjs` (27/12) : où la formule se trompe. Pour chaque marché et chaque sens, des situations (moment, carton rouge, domination, tirs, mouvement des cotes, style d’équipe lu par FreeLLM, ligue) sont mesurées chaque heure sur les questions des matchs réels et les paris fictifs réglés. Une correction sert en fictif si le passé la prouve, puis en réel si des matchs nouveaux la confirment ; retirée dès qu’ils la contredisent (`pronos/ajustements.json`, explications dans `pronos/erreurs.jsonl`). `labo.mjs`, une fois par jour : la variation de chaque statistique sur 5, 10 et 15 minutes, seule, par deux et par trois, pour chaque marché (≈20 000 essais par marché, plus ceux que FreeLLM propose) ; seule une piste confirmée sur des matchs jamais vus change la formule.