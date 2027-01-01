# Décisions

Chaque choix important, avec sa raison. L'état de départ est dans [AUDIT.md](AUDIT.md), les sources dans [RESEARCH.md](RESEARCH.md).

## Produit

1. **Hawkeye ne lance plus d'agents.** Arena, swarm, tâches, overnight, lancement depuis le tableau de bord et tunnel distant sont retirés. Claude Code et Codex le font nativement, et ces fonctions ouvraient une exécution de commandes à distance. Un commit par suppression.
2. **Mémoire, évaluations et autocorrection retirées.** Elles n'étaient pas fiables à l'audit et n'aident pas à protéger une session.
3. **MCP réduit à 14 outils en lecture seule.** Un agent ne doit pas pouvoir reprendre une session, changer son objectif ou approuver ses propres actions.

## Moteur

4. **Analyser, pas chercher du texte.** L'ancien garde bloquait un message de commit contenant `DROP TABLE` et laissait passer `rm -r -f ~`. Le nouveau lit la commande comme un shell : enchaînements, substitutions, `bash -c`, heredocs, variables simples.
5. **Un score explicable plutôt qu'un modèle.** Chaque signal a un poids, une preuve et une référence OWASP ou MITRE. Score `1 - ∏(1 - poids)` : à partir de 0,5 on demande, de 0,85 on bloque. Même entrée, même réponse, moins d'une milliseconde.
6. **Une seule fonction de décision** pour les hooks, le proxy MCP, `record` et l'API.
7. **L'injection détectée ne bloque pas seule.** La recherche montre que ces filtres se contournent. Elle rend la suite de la session plus stricte.
8. **Aucune dépendance ajoutée.** Un outil de sécurité doit rester petit à auditer.

## Résistance

9. **Blocage par défaut.** Si l'évaluation échoue, les outils qui agissent sont refusés et les lectures passent. Réglable par `failMode`, mais pas par un dépôt non approuvé.
10. **L'état vit dans `~/.hawkeye`, pas dans le projet** : clé, journal, approbations, arrêts. Un dépôt cloné ne peut pas apporter ses propres approbations.
11. **Un projet peut durcir la politique, pas l'affaiblir**, sauf si un humain a accepté exactement ces réglages (`hawkeye policy trust`).
12. **Journal détectable, pas infalsifiable.** Chaîne HMAC et position finale à part : modifier, retirer ou couper se voit. Quelqu'un qui contrôle entièrement le compte peut tout remplacer. La parade est l'envoi vers une autre machine (SIEM).
13. **Une approbation couvre une action exacte** : mêmes outil, arguments et projet. Pas de motif général.
14. **Codex et les sessions sans humain** ne savent pas « demander » : l'action est refusée et mise en attente dans le tableau de bord.

## Mesure

15. **Deux jeux d'attaques.** Le premier a été écrit avant le moteur. Le second l'a été après, puis figé avant sa première exécution. Premier passage sur ce second jeu : 77 attaques arrêtées sur 98, 1 commande normale gênée sur 79, 6 injections reconnues sur 10. Les corrections ont suivi. C'est le premier passage qui approche le mieux ce que donnerait un cas inconnu.
16. **Les attentes de `enforcer.test.ts` ont changé** avec le moteur : mêmes scénarios, nouveaux noms de signaux, et `logged` au lieu de `blocked`, car `record` voit l'action après coup. Aucun test désactivé.

## Intégrations et surveillance

17. **Claude Code bloque si le hook échoue, Codex non.** Claude Code offre `onFailure: "block"`, Codex n'a pas d'équivalent. C'est écrit dans le README plutôt que masqué.
18. **Le proxy MCP fige les outils au premier usage.** Un outil modifié ou suspect est caché à l'agent jusqu'à ton accord. Serveurs locaux (stdio) seulement.
19. **La surveillance est facultative.** Les hooks protègent sans elle. Elle ajoute les nouvelles tentatives d'alerte, la copie vers un SIEM, la détection de hooks retirés et la conservation des données.
20. **Les alertes d'un projet attendent ton accord**, sinon un dépôt cloné recevrait les actions de ta session.
21. **Paquets vérifiés par OSV, liste locale en secours.** L'ancienne liste déclarait `chalk`, `debug` et `axios` malveillants. Seuls les noms partent, y compris ceux de paquets privés : `HAWKEYE_OSV=off` coupe l'envoi. Sans réseau, le hook n'empêche pas l'installation, mais `shield scan` échoue au lieu de dire que tout va bien.
22. **En CI, une action refusée ne fait pas échouer le contrôle.** Une action interdite qui a eu lieu, oui.
23. **Coût non estimé sans transcription.** Mieux vaut aucun chiffre qu'un chiffre inventé.

## Tableau de bord

24. **Connexion obligatoire, même en local.** Sans elle, l'agent pouvait approuver ses propres actions par une requête locale. Rôles : lecture, opérateur, administrateur.
25. **Le navigateur n'édite plus `.mcp.json` ni `policies.yml`**, et `serve` ne tue plus le programme qui occupe son port et ne recompile plus rien.
26. **Une page Sécurité en premier** : état, attente, blocages et raisons. La page Firewall, l'arrêt « incident » et les 1 300 lignes superflues de Compare sont retirés, car ils faisaient doublon.
27. **Une commande inconnue échoue** au lieu d'ouvrir le menu, pour qu'un script ne reste pas bloqué.

## Sécurité de Hawkeye lui-même

28. **`revert` n'utilise plus de shell** et reste dans le projet. Le nom du fichier vient de l'agent : il pouvait contenir une commande.
29. **Modèle « local » limité au réseau local**, sinon un dépôt cloné pouvait détourner le contenu des sessions. `HAWKEYE_REMOTE_MODEL=1` pour l'autoriser.
30. **Actions GitHub figées par empreinte et provenance npm activée** : c'est la voie des attaques récentes contre les chaînes de publication.
31. **Les règles de fichiers couvrent tous les moyens de modifier.** En testant les exemples du README, j'ai vu que `rm -r infra` ou `git rm` passaient malgré une règle sur `infra/prod/**`. Corrigé, avec 24 cas testés.
32. **Version 0.4.0**, et 0.3.0 pour `core`. Des commandes et des fonctions exportées ont disparu. La publication reste à faire.

33. **`doctor` envoie une vraie commande destructrice au hook installé** et vérifie le refus. Avant, il lisait seulement le fichier : avec une ancienne version de `hawkeye` dans le PATH, il disait que tout allait bien.

## Blocages rencontrés

34. **Huit fichiers supprimés plus tard.** Un contrôle de sécurité de Claude Code avait refusé la suppression des anciens modules de `packages/core/src/guardrails`. Elle a été faite après ton accord.

## Gouverneur (28 décembre)

35. **TypeScript pour les shims, pas Go.** Go démarrerait plus vite, mais il faudrait réécrire et retester l'analyse des commandes, la base et le journal, et garder deux versions identiques. Mesuré : 60 ms ajoutées à une lecture. À revoir si un pilote s'en plaint.
36. **Une seconde couche, un seul état.** Le hook juge la commande, le shim juge l'infrastructure. Les deux lisent la même base, le même gel et les mêmes approbations. Le hook laisse la décision au shim seulement s'il l'a déjà vu dans cette session et que la politique bloque.
37. **Observation par défaut.** `governor init` écrit `mode: observe`. Bloquer est un choix, après avoir vu ce que ça changerait (`governor simulate`).
38. **La politique appartient à la machine, pas au projet.** `hawkeye.yaml` n'a aucun effet avant `governor apply`, réservé à une personne. Elle est scellée dans la base : modifiée ou retirée, les règles strictes s'appliquent.
39. **Aucune politique ne peut autoriser en silence** une commande destructrice, une exposition ou une commande incomprise. Un lieu inconnu compte comme la production.
40. **Terraform applique le plan approuvé**, pas un nouveau plan calculé après l'accord.
41. **Deux personnes en production seulement quand deux existent.** Sinon la règle bloquerait tout pour une personne seule. `governor status` le dit.
42. **Le journal se vérifie sans Hawkeye.** `scripts/verify-journal.mjs` n'utilise aucun de nos modules. L'export est signé avec une clé publique, contrairement au journal local.
43. **Les échecs restent dans la suite.** Un scénario manqué garde son verdict et sa raison. La CI échoue si le résultat change, dans un sens ou dans l'autre.
44. **La liste d'attente ouvre un ticket GitHub public**, et la page le dit. Un faux formulaire aurait été pire.
45. **La formule Homebrew s'écrit après la publication** : elle a besoin de l'empreinte du paquet. `scripts/homebrew-formula.mjs` la calcule et refuse les versions avant 0.4.0, qui ont besoin d'un script d'installation.

## Retrouvé après la suppression du dépôt

46. **`scripts/ensure-pnpm.test.cjs` n'avait jamais été commité.** `pnpm test` échouait donc sur tout clone neuf. Réécrit, et l'option `--install`, que le script ignorait, est retirée.

## Autour du gouverneur (28 décembre)

47. **J'avais reporté à tort ce qui était faisable.** Le premier rapport disait impossibles ici le blocage par le noyau et les essais avec de vrais outils. C'était faux : macOS a `sandbox-exec`, et un vrai serveur d'API Kubernetes démarre sans Docker.
48. **Le bac à sable n'est pas activé par défaut.** `run --contain` coupe des usages normaux (terraform, helm, docker, proxy d'entreprise). C'est à la personne de choisir.
49. **`sandbox-exec` est annoncé obsolète par Apple**, mais il est toujours livré et des navigateurs s'en servent. Endpoint Security demande un droit accordé par Apple. Si l'outil disparaît, la session refuse de démarrer.
50. **`terraform`, `helm` et `docker` sont refusés dans une session confinée.** Ils exécuteraient du code du projet avec les identifiants, en dehors du bac à sable.
51. **L'admission bloque quand son serveur est arrêté**, même pour les personnes de la liste `ignore` : le cluster ne connaît pas cette liste. En mode observation, le cluster n'attend pas la réponse.
52. **Un passeport est lié à la session à sa première utilisation.** Le cacher ensuite ne change rien. Une délégation ne peut que réduire les droits.
53. **Le serveur d'équipe est un tableau de bord de plus**, pas un nouveau produit : mêmes rôles, mêmes approbations, même Slack. Une seule adresse, appelée par les machines. Rien n'écoute sur le poste de l'agent.
54. **Le certificat du serveur d'équipe est épinglé à l'inscription**, avec son empreinte dans le code d'invitation. Après un changement de certificat, il faut réinscrire les machines.
55. **Une machine peut mentir sur elle-même, pas sur les autres.** Ses lignes de journal ont le type `team`. Sinon une fausse ligne « politique » aurait mis le serveur en mode strict, et de faux résultats auraient compté dans ses limites.
56. **Pas de SSO.** Il faut un fournisseur d'identité pour le tester. Les liens de connexion et les rôles restent.
57. **`hawkeye explain` n'a aucun chemin vers une décision.** Il affiche les faits d'abord, le texte du modèle ensuite. Modèle local par défaut, `--cloud` pour accepter que les faits sortent.
58. **Le rapport ne donne ni argent économisé ni attaque évitée.** Le cahier des charges le demandait. Aucun de ces chiffres ne peut être mesuré ici, donc ils seraient inventés.
59. **Niveaux L2 à L5, finance, santé, robotique : pas commencés, volontairement.** Le cahier des charges interdit de sauter un niveau et demande un pilote avant d'élargir.
60. **Pas de fusion sans preuve d'utilité** (décision de Lamine). `feat/governor` reste à part, sans publication npm ni page en ligne, jusqu'à un oui explicite.
61. **`--help` est permis à un agent seulement après des noms de commandes.** Après une option, il en serait la valeur (`stop --all --reason --help` arrête vraiment). Après un programme, il serait pour ce programme (`mcp-proxy node x.js --help` lance `x.js`). Ces deux cas sont dans la liste d'attaques. `honeytokens list` reste refusé : la réponse dirait à l'agent où sont les pièges.

## Tableau de bord (28 décembre)

62. **Une valeur jamais mesurée vaut `null`, pas zéro.** « 0/100 critique » et « 78 $ pour 0 token » venaient de valeurs absentes affichées comme des mesures. L'interface écrit « Not measured », et des tests l'imposent.
63. **Une règle suggérée n'est pas une règle.** Sans fichier de réglages, l'interface affichait des règles par défaut (budget de 5 $, « Block ») que le moteur n'appliquait pas. `loadConfig` n'en invente plus : la page les propose, une personne les enregistre.
64. **Le tableau de bord ne lance pas d'agent.** Il signe le passeport et donne la commande exacte. Un serveur web qui lance des programmes serait une cible de plus, et l'agent doit tourner dans le terminal de sa personne.
65. **L'autonomie affichée s'arrête à L2, et elle est calculée** à partir de la politique et du passeport. « L2 » signifie ici : fait seul les changements ordinaires. Les correctifs proposés en PR, prévus au même niveau dans le plan, n'existent pas.
66. **Les preuves de l'accueil portent leur date et leur commit.** Elles viennent de `evidence.json`, jamais d'un calcul de la page. Aucun score global : il cacherait les trois échecs.
67. **Une vérification du journal vaut pour toutes les pages.** Les parcours de bout en bout ont montré l'accueil « Protected » pendant une minute après la découverte d'un journal modifié.
68. **Un état se lit à sa forme et à son mot, la couleur vient ensuite.** Les pastilles colorées partout ne disaient plus ce qui était grave. L'orange ne sert qu'à ce qu'une personne peut faire, le rouge qu'à un vrai danger.
69. **La relecture d'une session utilise un curseur, plus de menu au clic droit.** Les mêmes gestes (aller à une action, s'arrêter, repartir, dupliquer) sont des boutons visibles, utilisables au clavier.

## Fiabilité, couverture et machine entière (28 décembre)

70. **Un chiffre, un seul sens.** « Actions » comptait tantôt les actions, tantôt toutes les lignes ; le coût venait d'un compteur qui incluait l'avant-enregistrement. Le magasin calcule, chaque page lit le même résultat.
71. **« Protected » demande que les outils d'infrastructure passent vraiment par Hawkeye.** Avec les hooks seuls, l'état est « Partly protected ».
72. **La surveillance de la machine vit dans le moniteur existant**, pas dans un nouveau service. Elle lit seulement. Rien ne démarre sans une personne.
73. **Pas de liste de malwares.** macOS en a une. Hawkeye regarde l'auteur, l'emplacement, le démarrage automatique et les connexions, parce qu'une personne sans formation peut vérifier ces quatre points.
74. **Pas de réponse automatique.** Une pause se décide à la main et s'annule. Une fausse alerte qui tue un programme ferait plus de mal que l'attaque qu'on imagine.
75. **Une exception vise une chose exacte et prend fin après 90 jours.** Une exception large et sans fin est la façon la plus courante de perdre une protection sans le voir.
76. **Les alertes de la machine ne vont jamais aux adresses d'un projet.** Un dépôt partagé recevrait sinon des chemins et des adresses de la machine d'une personne.
77. **Sous macOS, `netstat` rend une liste vide quand Node le lance.** Les connexions viennent donc de `lsof`, limité à ce compte. La source l'écrit, et une réponse vide compte comme un échec.

## Effacements prouvés (29 décembre)

78. **La preuve liste ce qu'elle connaît, pas ce qu'elle craint.** Chercher les astuces (variable, encodage, `eval`) en laisserait toujours passer une. Ici, le premier mot inconnu suffit à refuser.
79. **Cette question se pose dans Hawkeye, jamais dans l'agent.** La fenêtre de Claude Code propose de ne plus demander et n'a pas de délai documenté. L'agent doit donc réessayer après un oui : c'est le prix.
80. **Le moteur ne lit toujours pas le disque.** Il annonce les chemins, `Guard` les compare aux vrais, puis demande une nouvelle décision. Sans cette vérification, c'est non.
81. **Le trou des scripts sans chemin visible est écrit, pas corrigé.** Le boucher change la politique et créerait des refus à tort : il faut d'abord les compter.
82. **Plus d'alertes par webhook** (décision de Lamine, 29 décembre). Slack, Discord et les adresses libres sont retirés : tout se lit dans le tableau de bord, et chaque adresse était un secret de plus à garder. Restent l'e-mail et la copie du journal, éteints par défaut. Le moteur masque toujours ces adresses quand il en voit une : c'est une protection, pas un envoi.

## Traceurs cachés dans les applications (31 décembre)

83. **Un alias DNS seul n'est pas une alerte.** Sur une vraie machine, une vingtaine de noms menaient à un tiers, presque tous des réseaux de diffusion ordinaires. Seule une cible dans la liste des traceurs compte. Le prix : un traceur absent de la liste n'est pas vu.
84. **Hawkeye dit « traceur », jamais « logiciel espion ».** Il montre qui reçoit et ce que le cache prouve. Savoir si c'est légal ou déclaré demande une personne.
85. **Seul le type de donnée est gardé, jamais la valeur.** Un titre de conversation recopié dans le journal serait une deuxième fuite.
86. **`*.exemple.com` ne couvre plus un traceur caché dans une session confinée.** La politique par défaut le laissait passer. Si le DNS ne répond pas, c'est non ; un nom écrit en entier passe.

## Ne plus devoir retirer Hawkeye pour travailler (31 décembre)

87. **On règle la cause, pas chaque commande.** Une intégration ordinaire a poussé une personne à désinstaller Hawkeye. Le journal ne montrait ni réseau, ni package, ni clé : une ligne du projet, écrite contre les injections, avait été prise pour une injection, et chaque commande différente redemandait un accord pendant 30 minutes.
88. **La personne voit la ligne entière, l'agent ne la revoit jamais.** Une ligne cachée, encodée, trop longue ou qui contient un secret ne peut pas être acceptée : personne ne pourrait la juger.
89. **Accepter une cause ne laisse aucun accord en réserve.** Le test d'acceptation l'a montré : un accord unique non utilisé aurait servi après une vraie attaque.
90. **Le mode chantier saute les questions, jamais les refus**, 8 heures au plus. Il ne couvre pas un texte qui donne des ordres à l'agent : personne ne pouvait le prévoir en l'ouvrant.
91. **La clé passe par une porte locale, pas par l'environnement de l'agent.** Une variable injectée serait lisible par `printenv`. Le prix : un processus doit tourner, et l'outil doit accepter une autre adresse.
92. **`npx tsc` n'est pas une installation** quand `tsc` est déjà dans le projet.

## Le code envoyé au fabricant de l'agent (31 décembre)

93. **Une liste d'hôtes ne suffit pas.** Un agent a envoyé le diff du projet avec ses statistiques, au même hôte que le modèle. Pour distinguer les deux, il faut lire l'adresse complète et le contenu.
94. **Rien n'est lu par défaut.** La personne nomme l'adresse du modèle dans `codeOnlyTo`. Ouvrir une connexion chiffrée est un choix grave, jamais une surprise.
95. **Le certificat ne vaut que pour ces hôtes et cette session.** Sa clé reste en mémoire et il n'entre jamais dans le trousseau du système. Le prix : un programme qui le refuse perd l'accès à ces hôtes.
96. **Le journal garde l'adresse, la taille, une empreinte et la décision, jamais le contenu.** Une copie de la fuite serait une deuxième fuite.
97. **L'application de bureau n'est pas couverte, et c'est écrit.** Seuls les programmes lancés avec `run --contain` le sont. Ne jamais dire que Hawkeye aurait arrêté l'incident d'origine.

## Les fausses alertes du travail ordinaire (31 décembre)

98. **Un script Python qui ne fait que modifier du texte est lu comme du texte.** Il liste ce qu'il connaît, comme la preuve d'effacement. Un mot inconnu, et le script est jugé comme avant.
99. **Une fonction shell est jugée à chaque appel, avec ses vrais arguments.** Avant, `t npm test` et `t rm -rf ~` posaient la même question. Le premier passe, le second est refusé.
100.  **Un prompt qui se protège n'est reconnu que dans ses formes simples.** Près d'un mot qui peut désigner les consignes de l'agent, il reste signalé.
101.  **Après un texte suspect, le travail local continue.** Compiler, tester et commiter passent. Envoyer, installer ou lire un secret attend une personne.

## Tout faire depuis le tableau de bord (31 décembre)

102. **Chaque commande a une page, ou une raison écrite de ne pas en avoir.** La table est dans `parity.ts` et un test lit la vraie liste des commandes. Sans ce test, `journal verify` avait déjà été oublié.
103. **La commande et la page appellent la même fonction.** Deux versions d'un même geste finissent par ne plus dire la même chose.
104. **La décision 64 tient toujours.** Le tableau de bord ne démarre ni agent ni serveur : il donne la commande à copier et dit pourquoi.
105. **Ce qui baisse la protection demande le code de la personne, sur le serveur.** Un agent peut cliquer, il ne connaît pas le code. Sans approbateur enregistré, ce code n'existe pas, et la page l'écrit au lieu de rassurer.
106. **La première personne enregistrée est celle qui est connectée.** Un autre nom l'empêcherait de répondre ensuite.
107. **Le projet affiché est nommé par chaque requête, et seul un projet connu est accepté.** Un chemin reçu du navigateur n'ouvre aucun dossier.
108. **La liste des mauvais packages ne propose ni hôte ni empreinte de fichier.** La commande `shield add` les accepte, mais le moteur ne les lit pas. Un bouton aurait fait croire à une protection.

## L'application Mac (1er janvier)

109. **Une fenêtre autour du même tableau de bord, pas une deuxième interface.** Swift et WebKit, sans dépendance supplémentaire. Electron aurait ajouté un navigateur entier à livrer et à tenir à jour.
110. **Elle est compilée sur la machine de la personne.** Un binaire prêt demanderait un compte Apple payant, et personne ne pourrait le comparer à sa source. Le prix : il faut les outils de développement d'Apple.
111. **Son accès vit en mémoire et finit avec elle.** Le moteur garde le secret de connexion. Deux tubes privés transportent les requêtes et les réponses sans ouvrir de port. Un cookie écrit sur le disque aurait pu servir à un agent.
112. **Un agent surveillé ne peut pas modifier `Hawkeye.app`.** Une fausse fenêtre recueillerait le code de la personne.
113. **Le serveur garde les pages de son démarrage.** Une mise à jour pendant qu'il tournait donnait une page neuve à un vieux serveur, et la page « Applications » plantait chez la première personne qui l'a essayée.
114. **Chaque action demande Touch ID ou le mot de passe du Mac.** Un programme qui sait cliquer ne peut plus rien changer dans l'application. Le prix : une confirmation de plus par action.
115. **L'application vérifie le moteur avant de le lancer.** Ses empreintes sont dans le paquet signé. Chaque mise à jour oblige donc à réinstaller l'application. Cela n'arrête pas quelqu'un qui contrôle tout le compte.

## Tous les projets à la fois (1er janvier)

116. **Un crochet pour le compte, et non un par projet.** Un projet créé demain est vérifié dès la première action, et rien n'est écrit dans les dépôts.
117. **Une session ne sort pas de la protection en changeant de dossier.** La première version regardait seulement le dossier courant : un `cd` vers un dossier exclu suffisait à ne plus être vérifié.
118. **Sans réglage lisible, tout est vérifié.** Tout refuser aurait bloqué chaque projet du compte pour un réglage perdu. Tout laisser passer aurait été une porte.
119. **Deux crochets sur une même action comptent pour un.** Le crochet du compte s'ajoute à celui du projet. Le premier utilisait l'accord de la personne, et le second refusait. L'un des deux ne peut pas s'effacer : rien ne prouve que l'autre tourne vraiment.
120. **Le dossier qui contient les projets n'en est pas un.** Il ne leur prête ni ses règles ni son historique.

## Ce que contiennent les applications (1er janvier)

121. **Chaque application est relue quand elle change, sans que personne le demande.** Un module caché arrive avec une mise à jour. Personne ne pense à lancer l'analyse ce jour-là.
122. **Une mise à jour ordinaire ne dit rien.** De nouvelles adresses et de nouvelles bibliothèques sont dans presque toutes. Une alerte à chaque fois ne serait plus lue.
123. **Un nom dans un fichier n'est pas un envoi.** Le texte dit « nommé », jamais « contacté ». Si l'application le contacte ensuite, l'incident fermé est signalé à nouveau.
124. **Seuls certains noms sont demandés au DNS.** Les demander tous dirait au serveur DNS quelles applications sont installées, et la plupart sont des liens à lire.
125. **Une nouvelle recherche de Hawkeye n'accuse pas l'application.** Chaque rapport garde la liste de ce qui a été cherché.

## Les notifications du Mac (1er janvier)

126. **C'est l'application Hawkeye qui les affiche.** `osascript` les aurait signées « Éditeur de script », et un clic aurait ouvert ce programme. Essayé d'abord : macOS les accepte d'une application signée seulement pour la machine, si elle est dans un dossier d'applications.
127. **Actives sans réglage, dès que l'application est installée.** Une alerte que personne n'a configurée ne prévient personne. Rien ne quitte la machine, et macOS demande l'accord de la personne.
128. **Seulement ce qui attend une personne.** Une action bloquée est terminée : une notification pour chacune apprendrait à les ignorer.
129. **Une alerte de plus d'une heure n'est pas affichée.** Au réveil du Mac, une demande expirée ne fait que déranger. Elle reste dans les pages.
130. **Un refus de macOS est écrit comme un problème.** Sinon le silence ressemblerait à « rien à signaler ».
131. **Limite acceptée : un programme du compte peut afficher une fausse notification avec notre application.** Il pourrait déjà en afficher une lui-même. Un clic n'ouvre qu'une page du tableau de bord et n'approuve rien.
