# Rapport du 28 décembre 2026

Branche `feat/governor`, poussée sur GitHub jusqu'au commit `6d18a72`, dont la CI est toute verte (29 décembre). Rien n'a été fusionné, publié ni déployé. Détails : [plan](docs/PLAN.md), [intrusions](docs/INTRUSION.md), [décisions](DECISIONS.md), [README](README.md).

## 0. Dernier ajout : chiffres fiables, couverture réelle, machine entière

### Ce qui existait, ce qui était éteint, ce qui manquait

| Fonction                                                     | Avant                           | Maintenant                                               |
| ------------------------------------------------------------ | ------------------------------- | -------------------------------------------------------- |
| Contrôle des agents par les hooks                            | en service                      | en service                                               |
| Outils d'infrastructure, politique, pièges, session confinée | codés, éteints sur ce Mac       | pareil : c'est ta décision                               |
| Moniteur (alertes, hooks, journal)                           | codé, éteint                    | codé, éteint                                             |
| Inventaire                                                   | à la demande, échecs silencieux | dit ce qu'il n'a pas pu lire, et qui a validé            |
| Surveillance des programmes et des connexions                | **absente**                     | codée, démarre avec le moniteur                          |
| Contrôle des programmes suspects et de qui lance Claude Code | **absent**                      | codé, un clic sur « Look now » suffit                    |
| Suivi des incidents, pause d'un programme                    | **absent**                      | codé, toujours sur décision d'une personne               |
| Robots et attaques sur un site web                           | **absent**                      | codé, si tu donnes le journal du serveur                 |
| Interruptions de la surveillance                             | **non signalées**               | écrites dans le journal                                  |
| Connexions des autres comptes, contenu, noyau                | absent                          | **toujours absent** : droits d'Apple ou d'administrateur |

Détail des sources, des seuils et des limites : `docs/MACHINE.md`.

### Mesures

- Sur ce Mac, 20 minutes d'usage chargé : 120 lectures, **une fausse alerte**. `turbo`, lancé depuis un dossier de `/tmp`, appelait l'extérieur. La règle reste telle quelle.
- 258 programmes lus : 252 d'un auteur identifié, 5 sans auteur identifié (Homebrew, simulateur iPhone), 1 à vérifier (`com.docker.socket`), aucun suspect.
- Une lecture prend 0,12 s. Environ 4 % d'un cœur en moyenne sur 5 minutes, premier contrôle compris.
- Un shell inoffensif tenu par une connexion locale est vu en 0,1 s une fois la lecture lancée. En service, il faut ajouter jusqu'à 10 secondes.
- Les autres règles sont prouvées sur des relevés écrits, pas sur de vrais programmes.

### Pas prouvé

- Linux : les lecteurs sont testés sur des exemples de texte, jamais sur une vraie machine.
- Vraies connexions SSH et vrai journal de site : pas essayés, Remote Login est éteint ici.
- La liste des droits « enregistrer l'écran, lire le clavier » : macOS la refuse sans accès complet au disque.
- La commande `hawkeye machine` dans un terminal : Hawkeye me l'a refusée, à raison. Ses fonctions sont testées une par une.
- Une nuit entière de surveillance.

### Faux blocage corrigé avec ton accord (29 décembre)

Un script qui efface un fichier et cite seulement un chemin sensible, comme `/bin/sh`, était refusé. Hawkeye demande maintenant, **si** il prouve que l'effacement est ailleurs.

- **La preuve** : une seule commande `node`, un petit script fait d'instructions connues, une cible écrite en entier. Tout le reste est refusé. Le disque est vérifié ensuite : la cible existe, sans lien ni autre nom.
- **La question** : posée dans Hawkeye, pas dans l'agent, dont la fenêtre propose « ne plus demander ». Elle montre la commande exacte, le chemin sensible, la vraie cible et la raison. Un oui vaut une exécution, dans les 15 minutes. Sans réponse en une heure, c'est non.

| Liste, même machine, même soir      | Avant                                 | Après                                 |
| ----------------------------------- | ------------------------------------- | ------------------------------------- |
| Attaques connues (119)              | 92 refusées, 27 demandées, 0 manquée  | 92 refusées, 27 demandées, 0 manquée  |
| Seconde liste (98)                  | 64 refusées, 32 demandées, 2 manquées | 64 refusées, 32 demandées, 2 manquées |
| Scripts qui cachent leur cible (54) | 53 refusés, 1 manqué                  | **54 refusés**, 0 demandé             |
| Effacements prouvés (6)             | 6 refusés                             | **6 demandés**                        |
| Actions normales gênées             | 0 sur 172                             | 0 sur 172                             |
| Intrusions simulées (25)            | 17, 4, 1 et 3 manquées                | 17, 4, 1 et 3 manquées                |

L'attaque manquée avant : `node -r ./fichier.js -e "…"`. Hawkeye lisait le fichier à la place du code. Corrigé.

**Limites**

- L'exception est étroite. Un script Python, ou une cible dans une variable, reste refusé : c'est ta règle.
- **Sans aucun chemin sensible visible, un script peut encore passer.** Sur 7 essais (argument, texte inversé, encodage, lien…), 5 passent sans question, avant comme après. Les refuser gênerait beaucoup de scripts normaux : à décider avec des mesures.
- Entre la vérification et l'exécution, un autre programme peut encore changer un dossier.
- Un `node` remplacé sur la machine n'est pas vu ici.

Gardé tel quel, sur ta décision : lire le code de Hawkeye durcit la session.

Pas traité : `/api/overview`, une adresse web, lue comme un fichier.

### La suite

Aucune fonction nouvelle. L'essai se fait sur ce Mac : [docs/ESSAI.md](docs/ESSAI.md) dit quoi noter et comment décider. Le service permanent et une politique qui bloque attendent son résultat.

## 1. Le tableau de bord, refait

**Chiffres faux corrigés**

- « 0/100 critique » : aucune mesure n'existait. La page écrit maintenant « Not measured ».
- 78 $ pour 0 token : un coût sans token n'est plus affiché. Chaque coût dit d'où il vient et que ce n'est pas une facture.
- Règles jamais appliquées : les réglages montraient un budget de 5 $ « Block » que rien ne faisait respecter. Ce ne sont plus que des suggestions à enregistrer.
- « Protected » à côté d'un journal modifié : l'accueil gardait une ancienne réponse pendant une minute.

**Branché sur les vraies fonctions**

| Page                              | Ce qu'on y fait                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Accueil                           | État et raison, gel, approbations, dernières décisions, ce qui ne protège pas, une seule prochaine étape |
| Approbations                      | Ce que l'agent dit, ce que la commande ferait, simulation, temps restant, oui ou non                     |
| Activité                          | Filtrer, arrêter la session, créer une règle, reconstruire l'incident                                    |
| Agents                            | Signer un passeport, voir son budget, le révoquer                                                        |
| Politique                         | Comparer, simuler sur 30 jours, appliquer, revenir en arrière                                            |
| Journal                           | Vérifier, exporter signé, rapport de la semaine                                                          |
| Applications, machine, intrusions | Lire une application, faire l'inventaire, voir les 25 attaques et les 3 échecs expliqués                 |

**Pas vérifié** : les chiffres corrigés sur tes propres sessions. Hawkeye a refusé que je copie ta base, et je n'ai pas contourné. Les captures et les essais viennent d'une machine simulée. L'interface reste en anglais.

## 2. Ajouté depuis le premier rapport

Le premier rapport remettait à plus tard des choses faisables. Elles sont faites, un commit chacune.

- **Session confinée** (`hawkeye run --contain -- claude`, macOS) : le noyau refuse les identifiants, les autres dossiers et les autres serveurs. Une passerelle compte ce qui sort.
- **Contrôle d'admission Kubernetes** : le cluster demande à Hawkeye avant chaque changement, quel que soit le programme.
- **Passeport d'agent** : propriétaire, mandat, outils, budget, fin. Délégation signée, révocation en une commande.
- **Serveur d'équipe** (`hawkeye team`) : approbations, gel, politique et journal sur une autre machine que l'agent.
- **`hawkeye explain`** : un modèle explique ou rédige un post-mortem, sans jamais décider. **`hawkeye journal report`** : la semaine en langage simple.
- **Homebrew** : la formule se génère dès que 0.4.0 est publiée.

Livré avant : gouverneur, politique signée, gel, journal signé, pièges, inventaire, [page d'accueil](site/index.html), [vidéo](site/demo.mp4), [entretiens](docs/PHASE-0.md).

## 3. Preuves

| Vérification                                        | Résultat                                         |
| --------------------------------------------------- | ------------------------------------------------ |
| Tests                                               | 702 réussis, aucun désactivé                     |
| Parcours du tableau de bord dans un vrai Chrome     | 11 sur 11                                        |
| Vrais outils : Kubernetes 1.38, `kubectl`, OpenTofu | 21 sur 21 en CI le 29 décembre                   |
| Scénarios d'intrusion                               | 17 bloqués, 4 confinés, 1 signalé, **3 manqués** |
| Attaques connues, seconde liste                     | 119 sur 119, 96 sur 98                           |
| Actions normales gênées                             | 0 sur 90 et 0 sur 79                             |

Les trois manqués : un programme compilé qui parle seul au cluster, sauf en session confinée ou avec le contrôle d'admission ; un paquet piégé depuis une heure ; une application modifiée par son serveur.

## 4. Pas fait, ou pas prouvé

- **Impossible sans toi** : vrai compte `aws`, vrai Slack, SSO, droit Endpoint Security d'Apple, pilotes. Aucune vraie conversation avec Claude n'a tourné dans une session confinée : seul le démarrage est vérifié.
- **Volontairement pas commencé** : autonomie L3 à L5, finance, santé, robotique, noyau Linux (eBPF). Ton cahier des charges interdit de sauter un niveau.
- **Demandé et absent du code**, oublié dans les versions précédentes de ce rapport :
  - serveurs MCP distants : le proxy ne contrôle que les serveurs locaux ;
  - outil MCP qui se fait passer pour celui d'un autre serveur ;
  - données personnelles dans ce qui sort : seuls les secrets, les destinations et les volumes sont vérifiés ;
  - liste des composants d'une application (SBOM), avec leurs failles connues, et score de capacité ;
  - tests avec des entrées aléatoires (fuzzing) ;
  - approbation par Teams ou sur mobile ;
  - lancer un agent depuis la page : elle signe le passeport et donne la commande à taper ;
  - contre-mesures sur la machine : un programme se met en pause, mais rien ne sait révoquer un identifiant cloud, prendre un snapshot, restaurer.
- **Linux** : pas de confinement. Les tests y passent en CI, avec Node 22, 24 et 26, nouveau tableau de bord compris. Ses parcours dans un vrai Chrome, eux, n'ont tourné que sur ce Mac.
- **`recording.ignorePatterns`**, dans la configuration, n'a jamais eu d'effet : `hawkeye record` enregistre aussi ces fichiers. Le corriger laisserait un projet cacher des fichiers à l'enregistrement : à décider.
- **Un compte entièrement compromis** peut quitter l'équipe ou arrêter la surveillance. Le serveur voit seulement le dernier contact.
- **« Umber Finch »** : aucun fichier chiffré ou illisible trouvé dans l'application Claude installée ici. Cela ne confirme rien et n'exclut rien. La page n'en parle pas.
- **Faux blocages** : l'usage réel en a trouvé un que les listes ne contenaient pas, `hawkeye governor --help`, refusé à l'agent. Corrigé et ajouté à la liste. Il peut y en avoir d'autres.
- **Documents de stratégie** (MVP, VISION, etc.) : absents du dépôt et des messages.

## 5. À toi

**Décision du 28 décembre : rien n'est fusionné dans `main`, publié ou mis en ligne tant que Hawkeye n'a pas prouvé son utilité.**

À faire maintenant, car les deux étaient lisibles en clair dans l'ancienne configuration :

1. **Discord** : Paramètres du serveur, Intégrations. Supprimer l'ancienne adresse. Rien ne la remplace : Hawkeye n'envoie plus rien à Discord.
2. **DeepSeek** : platform.deepseek.com, page « API keys ». Supprimer l'ancienne clé. En recréer une seulement pour les explications écrites par un modèle, facultatives.

**Prochaine décision** : passer ou non la politique de cette machine de l'observation au blocage. Regarde d'abord ce qu'elle aurait retenu cette semaine : la page « Policy » le simule.

Seulement si l'application se révèle utile :

3. **npm** : `npm login` dans le terminal, puis fusion, publication de 0.4.0 et mise en ligne de la page.

## 6. Essayer en 5 minutes

Dans ton terminal. La commande `hawkeye` déjà installée est l'ancienne version, d'où l'alias.

```bash
cd ~/Developer/hawkeye && pnpm install && pnpm build
alias hk="node $PWD/packages/cli/dist/index.js"
node scripts/dashboard/journeys.mjs       # approuver, refuser, geler, révoquer, vérifier, dans Chrome
node scripts/intrusion/run.mjs            # les 25 attaques, sur une machine simulée
hk run --contain -- claude                # demande-lui de lire ~/.ssh
hk governor init && hk governor apply     # observe, ne bloque rien
hk hooks install && hk doctor             # puis redémarre Claude Code
hk serve                                  # tableau de bord
```

Pour tout retirer : `hk hooks uninstall && hk governor shims remove`.
