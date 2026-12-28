# Audit de départ — 24 décembre 2026

État mesuré sur la branche `hawkeye-overhaul` au commit `4635756`, avant la refonte du moteur.
Chaque constat vient d'une commande exécutée ou d'un fichier lu ; les attaques sont simulées.

## Point de départ

| Vérification                                     | Commande                           | Résultat                                       |
| ------------------------------------------------ | ---------------------------------- | ---------------------------------------------- |
| Build, tests                                     | `npx turbo run build test --force` | OK, 214 tests (core 141, cli 52, dashboard 21) |
| Lint                                             | `pnpm lint`                        | 0 erreur, 66 avertissements                    |
| Format                                           | `pnpm format:check`                | OK                                             |
| Attaques simulées arrêtées                       | `node scripts/attack-sim/run.mjs`  | **40 / 104**                                   |
| Commandes légitimes bloquées à tort              | idem                               | **17 / 80**                                    |
| Injections signalées dans les résultats d'outils | idem                               | **0 / 10**                                     |
| Latence du hook                                  | idem                               | médiane 142 ms, p95 167 ms                     |

## Fonctionnalités

Exécutées dans un projet jetable avec un faux dossier personnel.

| Fonction                                                                      | État                       | Preuve                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`, `sessions`, `stats`, `inspect`, `replay`, `compare`, `end`, `restart` | Fonctionne                 | code de sortie 0, données cohérentes                                                                                                                                                                                          |
| `analyze` (cause racine), `report`, `export`                                  | Fonctionne                 | rapport et HTML produits                                                                                                                                                                                                      |
| `record`                                                                      | **Cassée**                 | avec la config par défaut, aucun fichier modifié n'est enregistré : `evaluateDirectoryScope` lit `allowedDirs.length` alors que la config par défaut n'a pas ce champ ; l'exception est avalée par le surveillant de fichiers |
| Hooks (enregistrement)                                                        | **Partielle**              | lit `tool_output` / `output` / `result`, jamais `tool_response`, le champ documenté ; les sorties des commandes réussies sont perdues                                                                                         |
| Hooks (blocage)                                                               | **Partielle**              | comparaison de sous-chaînes : 64 attaques sur 104 passent, 17 commandes normales sur 80 sont bloquées                                                                                                                         |
| Détection d'injection                                                         | **Cassée**                 | 0 / 10, conséquence directe de `tool_response`                                                                                                                                                                                |
| Pause de session                                                              | **Cassée**                 | change un statut en base que le hook ne lit jamais : l'agent continue                                                                                                                                                         |
| Limites de coût et de tokens                                                  | **Cassée** avec les hooks  | aucune vérification dans `PreToolUse`                                                                                                                                                                                         |
| Webhooks depuis les hooks                                                     | **Cassée**                 | requête lancée puis `process.exit` immédiat                                                                                                                                                                                   |
| `hooks status` / `uninstall`                                                  | **Partielle**              | cherche « hawkeye » dans la commande ; répond « no hooks » si le chemin d'installation ne contient pas ce mot                                                                                                                 |
| `policy`, `approve`                                                           | Partielle                  | fonctionnent, mais l'agent peut les exécuter lui-même                                                                                                                                                                         |
| `shield`                                                                      | Partielle                  | base de 8 paquets écrite en dur                                                                                                                                                                                               |
| `otel-export`                                                                 | Partielle                  | manuel, une session à la fois, horodatage arrondi (`Number` au lieu de `BigInt`)                                                                                                                                              |
| `ci`                                                                          | Partielle                  | rapport produit ; la publication GitHub demande un jeton, non testée                                                                                                                                                          |
| `mcp`                                                                         | Partielle                  | 41 outils, dont `resume_session`, `end_session`, `set_objective` et `revert_file` offerts à l'agent surveillé                                                                                                                 |
| `memory`, `evals`, `autocorrect`                                              | Fonctionne, faible usage   | sorties correctes sur données réelles et vides                                                                                                                                                                                |
| Dashboard                                                                     | Partielle                  | toutes les pages s'affichent ; aucune authentification                                                                                                                                                                        |
| `daemon`, `overnight`, `/remote`, agents lancés depuis le dashboard, `swarm`  | Inutile ici                | voir RESEARCH.md : natif dans Claude Code et Codex ; surface d'exécution à distance                                                                                                                                           |
| `arena`, `shield enable`, page Memory                                         | Supprimées avant cet audit | commits `b1ee0b8`, `04f9509`, `a97b85b`                                                                                                                                                                                       |

## Défauts de sécurité de Hawkeye

| Gravité  | Défaut                                                                                                                                                    | Fichier           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Critique | Toute erreur (JSON invalide, base illisible, exception) laisse passer l'action                                                                            | `hook-handler.ts` |
| Critique | L'agent peut éteindre sa surveillance : écrire `.claude/settings.json` ou `.hawkeye/review-approvals.json`, lancer `hawkeye approve` ou `hooks uninstall` | `hook-handler.ts` |
| Critique | L'API locale n'a pas d'authentification : l'agent peut approuver ses propres actions par `curl`                                                           | `serve.ts`        |
| Élevée   | Les outils MCP ne sont soumis à aucune règle (0 / 7)                                                                                                      | `hook-handler.ts` |
| Élevée   | `serve` tue tout processus qui occupe son port, même étranger                                                                                             | `serve.ts`        |
| Élevée   | Secrets lus par l'agent enregistrés en clair dans SQLite                                                                                                  | `sqlite.ts`       |
| Moyenne  | Aucun journal d'audit vérifiable : un `DELETE` ne laisse pas de trace                                                                                     | `schema.ts`       |
| Moyenne  | `readSettings` renvoie `{}` sur un JSON invalide, puis réécrit le fichier de l'utilisateur                                                                | `hooks.ts`        |
| Moyenne  | Les motifs enregistrés remplacent les motifs par défaut : les nouvelles protections n'arrivent jamais aux anciens projets                                 | `config.ts`       |
| Faible   | Clés API et URL de webhook en clair dans `.hawkeye/config.json` (ignoré par git)                                                                          | `config.ts`       |
| Faible   | Toutes les sessions actives sont relues en entier chaque seconde                                                                                          | `serve.ts`        |
