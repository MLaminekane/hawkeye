# Rapport du 28 décembre 2026

Branche `feat/governor`, 100 % locale : rien n'a été poussé, publié ni déployé. Détails : [plan](docs/PLAN.md), [intrusions](docs/INTRUSION.md), [décisions](DECISIONS.md), [README](README.md).

## 1. Le dépôt supprimé

Les commits du 24 décembre ont été reconstruits depuis les journaux de session, puis comparés aux résultats de l'époque : identiques. Le travail de juin qui n'avait jamais été commité est perdu en partie (métadonnées détaillées des appels de modèles en OpenTelemetry, quelques tests). S'il te manque quelque chose, regarde l'ancien dossier dans la corbeille du Mac.

## 2. Ce qui est nouveau

- **Gouverneur** devant `kubectl`, `terraform`, `aws`, `gcloud`, `az` et `helm` : il trouve le lieu, montre ce qui serait détruit, demande à une ou deux personnes, puis enregistre. Sans réponse, c'est non.
- **Politique** `hawkeye.yaml` : vérifiée, simulée sur le passé, signée, avec retour arrière. Elle observe d'abord et ne bloque que si tu le demandes.
- **Gel** de tous les changements, **journal signé** vérifiable sans Hawkeye, reconstitution d'un incident.
- **Pièges** (faux identifiants), **inventaire** de la machine, **inspection** d'applications macOS.
- **Phase 0** : [page d'accueil](site/index.html), [vidéo de 31 s](site/demo.mp4), [script d'entretien et critères d'arrêt](docs/PHASE-0.md).

## 3. Preuves

| Vérification                          | Résultat                                                    |
| ------------------------------------- | ----------------------------------------------------------- |
| Tests                                 | 460 réussis, aucun désactivé                                |
| Scénarios d'intrusion                 | 15 bloqués, 3 confinés, 1 signalé, **3 manqués**            |
| Attaques connues, seconde liste       | 117 sur 117, 96 sur 98                                      |
| Actions normales gênées               | 0 sur 88 et 0 sur 79                                        |
| Temps ajouté à une lecture `kubectl`  | environ 60 ms                                               |
| Vulnérabilités connues (`pnpm audit`) | 0, après mise à jour : la reconstruction en avait ramené 49 |

Les trois manqués : un programme compilé qui parle seul au cluster, un paquet piégé depuis une heure, une application modifiée par son serveur.

## 4. Pas fait, ou pas prouvé

- **Jamais essayé avec de vrais outils** : `kubectl`, `terraform`, `aws` et Slack sont simulés. Une vraie session Claude Code n'a pas été lancée non plus. La CI n'a pas encore tourné sur Linux avec les scénarios.
- **Pas construit** : blocage dans le noyau, passerelle réseau, contrôle d'admission, serveur d'équipe, assistance IA, passeport d'agent, Homebrew. Ordre et raisons dans le [plan](docs/PLAN.md).
- **Un shim se contourne** par le chemin complet de l'outil ou par une API. Garde les identifiants de production hors des machines où travaillent les agents.
- **« Umber Finch »** : la lecture de l'application Claude installée ici (4.4212.0) ne montre aucun fichier chiffré ou illisible. Cela ne confirme pas ton information et ne l'exclut pas. Je ne l'ai écrite nulle part dans la page.
- **Documents de stratégie** (MVP, VISION, etc.) : absents du dépôt et du message, donc pas lus.

## 5. À toi

1. **Sauvegarder** : `git push -u origin feat/governor`. Tout n'existe que sur ce Mac.
2. **Renouveler** l'URL du webhook Discord et la clé DeepSeek, lues en clair dans l'ancienne configuration.
3. **Remettre les hooks** quand tu veux : ils ont été retirés de `.claude/settings.json` à ta demande. Ce fichier n'est pas commité.
4. Essayer sur un cluster de test, puis publier 0.4.0. La page ne doit pas être en ligne avant.

## 6. Essayer en 5 minutes

Dans ton terminal. La commande `hawkeye` déjà installée est l'ancienne version, d'où l'alias.

```bash
cd ~/Developer/hawkeye && pnpm install && pnpm build
alias hk="node $PWD/packages/cli/dist/index.js"
open site/index.html site/demo.mp4
node scripts/intrusion/run.mjs            # les 22 attaques, sur une machine simulée
hk governor shims install && hk governor init && hk governor apply   # observe, ne bloque rien
hk hooks install && hk doctor             # puis redémarre Claude Code
hk serve                                  # tableau de bord
```

Pour tout retirer : `hk hooks uninstall && hk governor shims remove`.
