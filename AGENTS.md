# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

# Préférences de l'utilisateur

- **Grill me / questions de cadrage** : poser les questions sous forme de cartes/fenêtres cliquables (outil AskUserQuestion) avec des choix à cliquer ou un champ à remplir (« Autre »), jamais un long texte à lire et à retaper. Recommandation en premier choix, libellés courts.

# PC de l'utilisateur (serveur de l'app)

- L'utilisateur a un PC **Windows** allumé et connecté en permanence, sur lequel il veut faire tourner le serveur de l'app (scans, règlement, bilans, rapports) pour ne plus dépendre du téléphone ouvert. Il donne l'accès complet à ce PC pour ça.
- Une session Claude **dans le cloud** (machine Linux « vm », effacée après inactivité) n'est PAS ce PC : ne jamais y installer un serveur « permanent ». Le serveur s'installe depuis une session Claude ouverte sur le PC lui-même (app Claude Desktop, ou `claude remote-control` dans un terminal du PC).
- Le serveur est dans `server/` (voir `server/README.md`) : installation sur le PC par `server/bootstrap.ps1`, tâche planifiée « adlane-serveur », icône « adlane serveur » sur le bureau, archive quotidienne dans `%USERPROFILE%\adlane-server\sauvegardes`.
- Choix de l'utilisateur (23/12, remplace celui du 20/10) : le PC fait TOUT (collecte, pronos, résultats, alertes Telegram, bilan du soir) ; le téléphone AFFICHE seulement (`src/core/pcPicks.ts`) et sauvegarde ses données. Planning du matin et onglet Scouting aussi sur le PC (`server/matin.ts`, affichés par `src/core/pcScouting.ts`).
- Choix de l’utilisateur (27/12) : la formule de l’app fait seule les pronos, en réel et en fictif ; Claude ne sert qu’à piloter et repérer les erreurs. FreeLLM (`server/freellm.mjs`) rédige le Scouting et les rapports d’après-match, sans calculer de pourcentage.
- Pronos : `server/pronos.mjs` (lancé et publié par `server/pronos.ts`), recherche de pistes `server/labo.mjs`, app desktop `server/bureau.mjs` + `bureau.html` (http://127.0.0.1:4173, visible seulement depuis le PC).

# Combinés (règle de l'utilisateur, 23/10)

- Le pipe réel ne propose des combinés que si une « recette » validée par le fictif existe : plus de 50 % sur 200 combinés ou plus (`src/core/comboTrainer.ts`). Sinon, paris simples seulement. Le fictif s'entraîne sur des combinés VIRTUELS composés à partir de ses paris simples (aucun doublon dans les courbes ni la calibration), UNIQUEMENT sur les matchs en direct à venir : aucun rattrapage sur l'historique (choix explicite, 23/10). Cote minimale d'un combiné : 1,4.
- Aucune mention ajoutée dans l'interface sans demande de l'utilisateur (il l'a refusé, ex. « Rejoué à la 21e… »).
