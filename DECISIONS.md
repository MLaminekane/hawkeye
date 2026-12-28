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

## Blocages rencontrés

17. **Huit fichiers à supprimer par toi.** Un contrôle de sécurité de Claude Code a refusé la suppression des anciens modules de `packages/core/src/guardrails`. Ils ne sont plus exportés ni utilisés, leurs tests passent encore. La commande est dans REPORT.md.
