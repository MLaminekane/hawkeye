# Rapport du 24 décembre 2026

Branche `hawkeye-overhaul`, rien n'a été poussé ni publié. Détails : [AUDIT](AUDIT.md), [RESEARCH](RESEARCH.md), [DECISIONS](DECISIONS.md), [README](README.md).

## 1. Ce qui marche maintenant

- **Blocage avant exécution** des commandes, fichiers, accès web et outils MCP : autoriser, demander ou bloquer, avec un score et la raison. Claude Code bloque aussi si Hawkeye tombe.
- **Contrôle humain** : `approve`, arrêt d'urgence `stop`, journal dont toute modification se voit (`audit verify`), `doctor` qui envoie une vraie attaque au hook installé.
- **Surveillance** en arrière-plan, alertes webhook, Slack, Discord et e-mail, export SIEM et OpenTelemetry, proxy MCP, action GitHub.
- **Tableau de bord** avec connexion, trois rôles et une page Sécurité en premier.

Preuves : 305 tests passent (178 core, 106 CLI, 21 dashboard), build, lint et format sans erreur, `pnpm audit` sans vulnérabilité connue.

## 2. Ce qui a été supprimé

Arena, swarm, tâches, mode nuit, tunnel et lancement d'agents : déjà natifs dans Claude Code et Codex, et ils ouvraient une exécution à distance. Mémoire, évaluations, autocorrection, page Firewall : peu fiables ou en double. MCP passe de 41 à 14 outils, en lecture seule. Un commit par suppression, annulable avec `git revert`.

## 3. Attaques simulées et charge

|                                     | Attaques arrêtées | Actions normales gênées | Injections repérées |
| ----------------------------------- | ----------------- | ----------------------- | ------------------- |
| Avant                               | 40 / 104          | 17 / 80                 | 0 / 10              |
| Maintenant, même liste              | 104 / 104         | 0 / 80                  | 10 / 10             |
| **Liste inconnue, premier passage** | **77 / 98**       | **1 / 79**              | **6 / 10**          |
| Même liste, après corrections       | 96 / 98           | 0 / 79                  | 10 / 10             |

Retiens la troisième ligne : environ une attaque nouvelle sur cinq passait. Latence médiane 50 à 85 ms, et 239 ms avec 40 agents simultanés (p95 474 ms, 1 438 ms avec 200 000 entrées au journal). Aucune mauvaise réponse sous charge.

## 4. Cassé, risqué ou non vérifié

- **Jamais essayé dans une vraie session** Claude Code ou Codex : les tests envoient au hook des appels au même format. De même pour l'action sur GitHub, le service installé pour de vrai, Windows et Linux, et les envois réels à Slack, Discord ou un serveur de mail.
- **Codex laisse passer l'action si le hook tombe.** Hawkeye n'est pas un bac à sable : un programme nuisible une fois lancé n'est pas vu.
- **Pour une entreprise, il manque** : serveur central, SSO, TLS intégré, SBOM. Les données restent par machine.
- **Tes secrets** : `.hawkeye/config.json` contient en clair une URL de webhook et une clé API. Je les ai vues en lisant le fichier. Il vaut mieux les renouveler.

## 5. Tes décisions

1. **Supprimer 8 anciens fichiers inutilisés.** Un contrôle de Claude Code m'a refusé cette suppression, donc je ne l'ai pas contournée. Vérifié sur une copie, le reste compile et passe ses tests :
   `git rm packages/core/src/guardrails/{agent-firewall,egress-monitor,supply-chain}{,.test}.ts packages/core/src/guardrails/{content-scanner,policy-engine}.ts`
2. **Numéro de version et publication.** Des commandes ont disparu : je conseille 0.4.0. L'action GitHub ne marchera qu'après la publication.
3. **Fusionner dans main**, après ton essai dans une vraie session.

## 6. Tester en 5 minutes

Dans ton propre terminal, pas depuis un agent. Le `hawkeye` installé sur ta machine est l'ancienne version, d'où l'alias.

```bash
cd ~/Developer/Hawkeye && git switch hawkeye-overhaul && pnpm install && pnpm build
alias hk="node $PWD/packages/cli/dist/index.js"
hk hooks install && hk doctor             # puis redémarre Claude Code ; dans Codex, tape /hooks
hk policy trust                           # accepte ton webhook actuel, sinon il ne reçoit plus rien
hk policy test -- "terraform apply"        # montre la décision, n'exécute rien
node scripts/attack-sim/run.mjs           # rejoue les attaques simulées
hk serve                                  # tableau de bord
```

Pour revenir en arrière : `git switch chore/refresh-2026-12 && pnpm install && pnpm build`, puis réinstalle les hooks.
