# Hawkeye, gouverneur et boîte noire : état et plan

28 décembre 2026. Les documents de stratégie cités dans le cahier des charges (MVP, VISION, CYBER, SENTINEL, KERNEL, ATTACK-SCENARIOS, ZERO-DAY, DOMAINS, ROADMAP, APP-INSPECTOR, PILLARS) ne sont ni dans le dépôt ni dans le message. Ce plan part du cahier des charges seul.

## Où en est chaque phase

| Phase                | Fait et testé                                                                                                                                               | Manque                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **0. Validation**    | Page, vidéo, script d'entretien, critères ([PHASE-0](PHASE-0.md))                                                                                           | Mise en ligne, entretiens                                                      |
| **1. Guard**         | Shims, classement, lieu, aperçu, approbation à une ou deux personnes, Slack, politique signée, simulation, retour arrière, gel, journal signé et vérifiable | Essai sur un vrai cluster et un vrai compte, publication npm, formule Homebrew |
| **2. Sentinel-lite** | Pièges, inventaire, inspection d'applications macOS                                                                                                         | Passerelle de sortie réseau, surveillance par un second programme              |
| **3. Assistance IA** | Rien                                                                                                                                                        | Tout                                                                           |
| **4. Système**       | Pare-feu MCP pour les serveurs locaux (existait)                                                                                                            | eBPF et LSM, Endpoint Security, contrôle d'admission Kubernetes                |
| **5. Équipe**        | Rien                                                                                                                                                        | Serveur central, SSO, bacs à sable jumeaux                                     |
| **6. Autonomie**     | Limite de changements par heure et par agent                                                                                                                | Niveaux L0 à L5, place de marché                                               |

Piliers transversaux : le budget et le pare-feu d'injections existaient. L'approbation est protégée contre la fatigue par une attente après un refus et un mot à retaper. Le passeport d'agent, la délégation et la gouvernance de la mémoire ne sont pas commencés.

## La suite, dans l'ordre

Le code n'est pas ce qui prend du temps : 29 minutes séparent le dépôt réparé du dernier commit de code des phases 1 et 2. Ce sont les accès, les accords et les personnes. La colonne « Attend » est donc la plus importante.

| #   | Étape                                                    | Attend                                                         | Dépense                           | Terminé quand                                                        |
| --- | -------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------- |
| 1   | Essai réel : cluster `kind`, compte cloud de test, Slack | Toi : Docker lancé, un compte, un espace Slack                 | Quelques ressources de test       | Les scénarios 1 et 15 passent avec les vrais outils                  |
| 2   | Publication 0.4.0, puis formule Homebrew                 | Toi : npm. La formule a besoin de l'empreinte du paquet publié | 0                                 | Installation en moins de 5 minutes sur une machine vierge            |
| 3   | Entretiens et trois pilotes en observation               | Des gens                                                       | 0                                 | Critères de [PHASE-0](PHASE-0.md)                                    |
| 4   | Contrôle d'admission Kubernetes                          | L'étape 1                                                      | 0                                 | Le scénario 20b devient « bloqué » pour Kubernetes                   |
| 5   | Passerelle de sortie réseau pour les sessions d'agent    | Un pilote qui la demande                                       | 0                                 | Une donnée sortie par petits morceaux est comptée (limite du sc. 11) |
| 6   | Serveur d'équipe : politique, approbations, journal      | Un pilote qui paie ou s'engage                                 | Hébergement                       | Une approbation donnée ailleurs que sur la machine de l'agent        |
| 7   | Assistance IA qui explique, sans jamais décider          | L'étape 6                                                      | Appels au modèle                  | Aucun verdict ne change quand le modèle ment                         |
| 8   | Endpoint Security (macOS), eBPF (Linux)                  | Apple : un droit spécial, accordé sur demande                  | Compte développeur Apple, 99 $/an | Le scénario 20b devient « bloqué » en général                        |

**Pourquoi l'admission avant le noyau.** Le scénario 20b, un programme qui parle directement au cluster, est la plus grosse faille. Le cluster lui-même peut le refuser, quel que soit le programme, et il suffit d'un service web. Le noyau demande un autre langage, un accord d'Apple et une machine Linux.

## Risques

| Risque                                                                   | Ce qui le réduit                                                                        |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Claude Code, Codex ou les clouds ajoutent la même chose                  | Rester neutre : une politique et un journal pour tous les agents. À tester en entretien |
| Un vrai `kubectl` ou `terraform` se comporte autrement que la simulation | Étape 1 avant toute publicité. Mode observation par défaut                              |
| Les gens approuvent sans lire                                            | Mesurer le délai de réponse chez les pilotes. Moins de demandes, mieux ciblées          |
| Un contournement connu donne une fausse impression de sécurité           | Les trois échecs sont sur la page d'accueil et dans le README                           |
| Une seule personne maintient un outil de sécurité                        | Peu de dépendances, code lisible, attaques rejouées à chaque modification               |
| Hawkeye bloque un travail urgent                                         | Refus expliqué, `rollback` en une commande, terminal de la personne jamais touché       |

## Mesures

| Quoi                         | Valeur                                             | Comment la refaire                        |
| ---------------------------- | -------------------------------------------------- | ----------------------------------------- |
| Hook, médiane et 95 %        | environ 80 ms et 103 ms                            | `node scripts/attack-sim/run.mjs`         |
| Shim, lecture `kubectl`      | 105 ms, dont 44 ms pour le faux `kubectl` lui-même | 30 appels dans le laboratoire             |
| Attaques connues arrêtées    | 117 sur 117                                        | même commande                             |
| Attaques de la seconde liste | 96 sur 98                                          | `--corpus scripts/attack-sim/heldout.mjs` |
| Actions normales gênées      | 0 sur 88 et 0 sur 79                               | mêmes commandes                           |
| Scénarios d'intrusion        | 15 bloqués, 3 confinés, 1 signalé, 3 manqués       | `node scripts/intrusion/run.mjs`          |
| Fatigue d'approbation        | pas mesurée : il faut de vraies personnes          | pilotes                                   |

La CI refuse un changement qui dépasse 400 ms au hook (95 %), manque une attaque connue de plus ou gêne une action normale.

## Modèle économique, à vérifier

Le cahier des charges prévoit un cœur libre, une offre Team entre 25 et 49 $ par personne et une offre Enterprise. Rien ne le confirme encore. La question 8 de l'entretien sert à cela. Ne construis pas la facturation avant l'étape 6.
