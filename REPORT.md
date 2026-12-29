# Rapport du 28 décembre 2026

Branche `feat/governor`, poussée sur GitHub sauf les derniers commits, qui sont seulement sur ce Mac. Rien n'a été fusionné, publié ni déployé. Détails : [plan](docs/PLAN.md), [intrusions](docs/INTRUSION.md), [décisions](DECISIONS.md), [README](README.md).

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
| Tests                                               | 613 réussis, aucun désactivé                     |
| Parcours du tableau de bord dans un vrai Chrome     | 10 sur 10                                        |
| Vrais outils : Kubernetes 1.38, `kubectl`, OpenTofu | 22 sur 22, pas refait depuis le tableau de bord  |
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
  - contre-mesures sur la machine : arrêter un programme, révoquer un identifiant cloud, prendre un snapshot, restaurer.
- **Linux** : pas de confinement. Le reste y passait en CI, avec Node 22, 24 et 26. Le nouveau tableau de bord n'est pas poussé : il n'a tourné que sur ce Mac.
- **Un compte entièrement compromis** peut quitter l'équipe ou arrêter la surveillance. Le serveur voit seulement le dernier contact.
- **« Umber Finch »** : aucun fichier chiffré ou illisible trouvé dans l'application Claude installée ici. Cela ne confirme rien et n'exclut rien. La page n'en parle pas.
- **Faux blocages** : l'usage réel en a trouvé un que les listes ne contenaient pas, `hawkeye governor --help`, refusé à l'agent. Corrigé et ajouté à la liste. Il peut y en avoir d'autres.
- **Documents de stratégie** (MVP, VISION, etc.) : absents du dépôt et des messages.

## 5. À toi

**Décision du 28 décembre : rien n'est fusionné dans `main`, publié ou mis en ligne tant que Hawkeye n'a pas prouvé son utilité.**

À faire maintenant, car les deux étaient lisibles en clair dans l'ancienne configuration :

1. **Discord** : Paramètres du serveur, Intégrations, Webhooks. Supprimer l'ancien, puis créer le nouveau.
2. **DeepSeek** : platform.deepseek.com, page « API keys ». Supprimer l'ancienne clé, puis créer la nouvelle.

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
