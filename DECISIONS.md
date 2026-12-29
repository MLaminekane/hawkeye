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
83. **`recording.ignorePatterns` est retiré.** Ce réglage n'a jamais eu d'effet. Le faire marcher aurait laissé un projet cacher des fichiers à l'enregistrement. Une ancienne configuration qui le contient reste lisible.
84. **Un script Python qui ne peut que modifier du texte n'est plus jugé sur les mots de ce texte.** `rmSync("/etc")` dans un texte à écrire n'efface rien, et le même texte passait déjà avec `cat` ou l'outil d'écriture. La preuve suit la règle 78 : elle connaît quelques mots et le module `re`, tout autre mot la fait tomber et le refus reste. Les fichiers ouverts sont jugés comme avant.

## Le cœur seulement (29 décembre)

Décision de Lamine : garder le contrôle des agents, les approbations, le journal, les sessions et les réglages. Le reste part, une partie par commit, et chaque commit s'annule avec `git revert`.

85. **Plus de grand menu dans le terminal.** `hawkeye` sans commande affiche l'aide. Le menu refaisait en 3 900 lignes ce que les commandes et le tableau de bord font déjà, et il savait aussi préparer des sessions (`/new`), ce qui n'est plus le rôle de Hawkeye.
86. **Plus de page Compare.** Comparer deux sessions reste possible avec `hawkeye compare`.
87. **Plus de page Applications ni de `hawkeye inspect-app`.** Lire le contenu d'une application macOS n'a pas de rapport avec ce que font les agents. Les scénarios 7 et 8 des tests d'intrusion partent avec, dont une attaque manquée : le compte des manquées baisse parce que la question n'est plus posée, pas parce qu'elle est résolue.
88. **Plus de page Intrusion tests ni de `evidence.json`.** Ces chiffres parlent du code, pas de la machine de la personne. Ils restent dans `docs/INTRUSION.md` et dans la sortie des scripts, attaques manquées comprises.
89. **Hawkeye ne surveille plus le Mac.** `hawkeye machine`, `hawkeye inventory`, la page « This machine » et leurs incidents partent (les règles 72 à 77 ne servent plus). Ce travail revient au système et à un antivirus ; ici, il donnait surtout des outils légitimes à relire. Le moniteur garde ce qui touche les agents : hooks disparus, journal, alertes, rétention. Les pièges (`hawkeye honeytokens`) restent, parce que c'est le contrôle des agents qui les lit.
90. **Plus de sessions confinées (`hawkeye run --contain`).** Elles reposaient sur le bac à sable de macOS, seulement si une personne lançait l'agent ainsi. Les agents ont maintenant leur propre bac à sable. Conséquence à connaître : plus rien, dans Hawkeye, ne limite un programme une fois qu'il tourne, et plus rien ne compte le volume qui sort. Les scénarios 11b et 20c partent avec.
91. **Plus de serveur d'équipe.** Il y a une seule machine et une seule personne. Le journal peut encore partir ailleurs : export signé, ou copie vers une plateforme de logs (`siem`).
92. **Plus de gouverneur d'infrastructure** : shims, `hawkeye.yaml`, contrôle d'admission, passeports, Slack, `hawkeye run`, pages Agents et Policy. Le moteur juge toujours les commandes `kubectl`, `terraform` et `aws` telles qu'elles sont écrites. Ce qui est perdu, à savoir :
    - Hawkeye ne regarde plus quel cluster ou quel compte est touché, ne montre plus d'aperçu et ne compte plus les changements. Sept scénarios d'intrusion sur 22 sont maintenant manqués, contre 3 sur 25 avant.
    - Donner un droit d'administrateur AWS ou couper CloudTrail passait par les shims. Le moteur seul laisse passer ces deux commandes : c'est écrit (15b), pas corrigé, parce que rien ne s'ajoute pendant ce tri.
    - Une action refusée ne reste plus suspendue en attendant une réponse : après un oui, l'agent réessaie.
    - `kubectl get` est refusé pendant un gel : seul le gouverneur savait prouver que c'était une lecture.
    - Les anciens shims, dans `~/.hawkeye/shims`, ne marchent plus. S'ils ont été installés, il faut effacer ce dossier et l'enlever du `PATH`.
93. **Le code d'un approbateur sert maintenant à chaque oui**, dans le terminal. Avant, il ne protégeait que les demandes du gouverneur : un oui à l'agent n'en demandait pas. Refuser ou retirer un oui n'en demande jamais.
94. **Plus de page d'accueil, de vidéo ni de plan.** `site/`, `scripts/demo`, `docs/PLAN.md` et `docs/PHASE-0.md` décrivaient le gouverneur, et rien ne les publiait.
95. **Un seul panneau sur l'accueil pour ce qui protège et ce qui ne protège pas.** « What is covered now » et « Protections, one by one » disaient deux fois la même chose. « Agents checked » n'est plus jamais « On » si un autre agent, un autre projet ou une panne du hook échappe au contrôle.
