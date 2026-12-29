# Hawkeye, gouverneur et boîte noire : état et plan

28 décembre 2026. Les documents de stratégie cités dans le cahier des charges (MVP, VISION, CYBER, SENTINEL, KERNEL, ATTACK-SCENARIOS, ZERO-DAY, DOMAINS, ROADMAP, APP-INSPECTOR, PILLARS) ne sont ni dans le dépôt ni dans le message. Ce plan part du cahier des charges seul.

## Où en est chaque phase

| Phase                  | Fait et testé                                                                                                                                                                                         | Manque                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Validation**      | Page, vidéo, script d'entretien, critères ([PHASE-0](PHASE-0.md))                                                                                                                                     | Mise en ligne, entretiens                                                                                                                                                   |
| **1. Guard**           | Shims, classement, lieu, aperçu, approbation à une ou deux personnes, Slack, politique signée, simulation, retour arrière, gel, journal signé et vérifiable. Essai avec un vrai `kubectl` et OpenTofu | Vrai compte cloud, vrai Slack, Teams et mobile, fuzzing, publication npm                                                                                                    |
| **2. Sentinel-lite**   | Pièges, inventaire, inspection d'applications macOS, passerelle de sortie pour les sessions confinées                                                                                                 | Jumeau de test pour les applications, réseau des autres programmes, données personnelles en sortie, SBOM, score de capacité, arrêt d'un programme, snapshot et restauration |
| **3. Assister (L2)**   | Explication et brouillon de post-mortem par un modèle, rapport hebdomadaire                                                                                                                           | Correctifs en PR, correspondance CVE et production, rotation des secrets : il faut un dépôt et un cloud réels                                                               |
| **4. Noyau et MCP**    | Confinement par le noyau macOS, contrôle d'admission Kubernetes, pare-feu MCP des serveurs locaux                                                                                                     | eBPF et LSM sur Linux, Endpoint Security, journaux des clouds, serveurs MCP distants, outils MCP qui en imitent un autre                                                    |
| **5. Équipe (L3, L4)** | Serveur d'équipe : politique, approbations, gel, journal, rôles                                                                                                                                       | SSO, jumeaux d'infrastructure, actions approuvées d'avance, packs de conformité                                                                                             |
| **6. Autonomie (L5)**  | Rien, volontairement                                                                                                                                                                                  | Tout                                                                                                                                                                        |

Le [tableau de bord](DASHBOARD.md) pilote ce qui est dans la colonne « Fait » et dit sur l'écran ce qui manque.

Piliers transversaux : le passeport d'agent existe, avec délégation signée, budget et révocation. L'approbation est protégée contre la fatigue par une attente après un refus et un mot à retaper, et le rapport signale les réponses trop rapides pour être lues. La gouvernance de la mémoire n'est pas commencée.

## La suite, dans l'ordre

Il reste surtout ce que le code ne peut pas fournir : des accès, des accords et des personnes.

| #   | Étape                                      | Attend                                        | Dépense                           | Terminé quand                                                              |
| --- | ------------------------------------------ | --------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------- |
| 2   | Compte cloud de test et espace Slack       | Toi : un compte, un espace                    | Quelques ressources de test       | Le scénario 15 passe avec le vrai `aws`, une vraie réponse arrive de Slack |
| 3   | Publication 0.4.0, puis formule Homebrew   | Toi : npm, puis un dépôt `homebrew-…`         | 0                                 | Installation en moins de 5 minutes sur une machine vierge                  |
| 4   | Entretiens et trois pilotes en observation | Des gens                                      | 0                                 | Critères de [PHASE-0](PHASE-0.md)                                          |
| 5   | Confinement sur Linux (Landlock ou eBPF)   | Une machine Linux, un pilote qui la demande   | Une machine                       | Le scénario 20c passe sur Linux                                            |
| 6   | SSO du serveur d'équipe                    | Un pilote et son fournisseur d'identité       | 0                                 | Une personne retirée de l'annuaire ne peut plus approuver                  |
| 7   | L2 : correctifs proposés en PR             | Un pilote qui a passé un mois en blocage      | Appels au modèle                  | Une PR fusionnée par une personne, chez un pilote                          |
| 8   | Endpoint Security (macOS)                  | Apple : un droit spécial, accordé sur demande | Compte développeur Apple, 99 $/an | Le scénario 20b devient « bloqué » sans `--contain`                        |

## Risques

| Risque                                                         | Ce qui le réduit                                                                        |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Claude Code, Codex ou les clouds ajoutent la même chose        | Rester neutre : une politique et un journal pour tous les agents. À tester en entretien |
| Un vrai outil se comporte autrement que la simulation          | Fait pour `kubectl` et OpenTofu. Étape 2 pour `aws`. Mode observation par défaut        |
| Les gens approuvent sans lire                                  | Mesurer le délai de réponse chez les pilotes. Moins de demandes, mieux ciblées          |
| Un contournement connu donne une fausse impression de sécurité | Les trois échecs sont sur la page d'accueil et dans le README                           |
| Une seule personne maintient un outil de sécurité              | Peu de dépendances, code lisible, attaques rejouées à chaque modification               |
| Hawkeye bloque un travail urgent                               | Refus expliqué, `rollback` en une commande, terminal de la personne jamais touché       |

## Mesures

| Quoi                         | Valeur                                             | Comment la refaire                         |
| ---------------------------- | -------------------------------------------------- | ------------------------------------------ |
| Hook, médiane et 95 %        | 79 ms et 107 ms                                    | `node scripts/attack-sim/run.mjs`          |
| Shim, lecture `kubectl`      | 105 ms, dont 44 ms pour le faux `kubectl` lui-même | 30 appels dans le laboratoire              |
| Attaques connues arrêtées    | 119 sur 119                                        | même commande                              |
| Attaques de la seconde liste | 96 sur 98                                          | `--corpus scripts/attack-sim/heldout.mjs`  |
| Actions normales gênées      | 0 sur 90 et 0 sur 79                               | mêmes commandes                            |
| Scénarios d'intrusion        | 17 bloqués, 4 confinés, 1 signalé, 3 manqués       | `node scripts/intrusion/run.mjs`           |
| Vrais outils                 | 22 vérifications sur 22                            | `node scripts/real-tools/run.mjs`          |
| Fatigue d'approbation        | pas mesurée : il faut de vraies personnes          | `hawkeye journal report`, chez les pilotes |

La CI refuse un changement qui dépasse 400 ms au hook (95 %), manque une attaque connue de plus ou gêne une action normale.

## Modèle économique, à vérifier

Le cahier des charges prévoit un cœur libre, une offre Team entre 25 et 49 $ par personne et une offre Enterprise. Rien ne le confirme encore. La question 8 de l'entretien sert à cela. Ne construis pas la facturation avant l'étape 4.
