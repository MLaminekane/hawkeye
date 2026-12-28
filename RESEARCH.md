# Recherche : état de l'art au 24 décembre 2026

Les faits viennent des pages citées, lues ce jour. « Source secondaire » signale ce que je n'ai pas pu vérifier sur la page officielle.

## Sécurité des agents

- **OWASP Top 10 des applications agentiques 2026** ([source](https://genai.owasp.org/top-10-for-agentic-applications-2026/)) : dix risques, ASI01 (détournement d'objectif) à ASI10 (agents hors de contrôle), et un principe, la moindre autonomie. Chaque signal de Hawkeye renvoie à ces identifiants.
- **MITRE ATLAS** ([analyse Akamai](https://www.akamai.com/blog/ai/2026/jun/mitre-atlas), [enquête MITRE sur OpenClaw](https://www.mitre.org/sites/default/files/2026-02/PR-26-00176-1-MITRE-ATLAS-OpenClaw-Investigation.pdf)) : techniques propres aux agents, dont l'exfiltration par outil (AML.T0086), la modification de la configuration de l'agent (T0081) et l'empoisonnement d'outil (T0110).
- **La détection de texte ne suffit pas.** « The Attacker Moves Second » ([arXiv 2510.09023](https://arxiv.org/abs/2510.09023)) contourne 12 défenses, la plupart avec plus de 90 % de réussite. Conséquence : chez Hawkeye, une injection détectée rend la session plus stricte, mais la protection repose sur le contrôle des actions.
- **Trio dangereux** ([Simon Willison](https://simonwillison.net/2025/jun/16/the-lethal-trifecta/)) : contenu non fiable, données privées et communication vers l'extérieur dans une même session. C'est une propriété de la session, pas d'une commande.
- **MCP** ([guide OWASP](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html), [« rug pull »](https://arxiv.org/pdf/2512.06556v2)) : figer la définition des outils par empreinte, traiter leurs réponses comme non fiables, faire valider par un humain avec tous les paramètres.
- **Les fichiers d'un dépôt sont une entrée hostile** : [CVE-2025-59536](https://research.checkpoint.com/2026/rce-and-api-token-exfiltration-through-claude-code-project-files-cve-2025-59536/) et [CVE-2026-40068](https://nvd.nist.gov/vuln/detail/cve-2026-40068) passent par la configuration de projet de Claude Code. La configuration de Hawkeye a le même problème si elle peut s'affaiblir seule.

## Intrusion et chaîne d'approvisionnement

- **ATT&CK v19** ([source](https://attack.mitre.org/resources/updates/updates-april-2026/)) sépare la furtivité de l'affaiblissement des défenses (TA0112), ce qui correspond à la catégorie « guard_tampering ».
- **Paquets malveillants** : la base OSV recense les signalements OpenSSF sous des identifiants `MAL-` ([OpenSSF](https://openssf.org/?p=11003), [API par lot](https://google.github.io/osv.dev/post-v1-querybatch/)). Une source secondaire compte 2 128 signalements entre le 1er septembre et le 16 octobre 2026, dont 1 299 sur npm ([Safeguard](https://safeguard.sh/resources/blog/osv-malicious-package-reports-by-ecosystem-sep-oct-2026)). Une liste locale tenue à la main ne peut pas suivre.

## DevSecOps

- **OpenTelemetry** : les conventions GenAI et MCP sont encore en « Development » ([source](https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-agent-spans/)). L'export reste utile, les noms d'attributs peuvent changer.
- **SBOM, signature** : utiles pour publier Hawkeye, pas pour protéger une session d'agent. Non retenus comme fonctions du produit.

## Ce que les agents font déjà

| Fonction                               | Claude Code                                                                                                                                                     | Codex                                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Plusieurs agents, arbres de travail    | [Équipes](https://code.claude.com/docs/en/agent-teams) (expérimental), [vue des agents](https://code.claude.com/docs/en/agent-view)                             | [Sous-agents](https://developers.openai.com/codex/subagents)                                              |
| Tâches planifiées, contrôle à distance | `/loop`, `/schedule`, contrôle à distance                                                                                                                       | Automatisations de l'application (source secondaire)                                                      |
| Bac à sable                            | [Oui](https://code.claude.com/docs/en/sandboxing), désactivé par défaut, commandes shell seulement ; la page précise que ce n'est pas une frontière de sécurité | Oui, réseau coupé par défaut                                                                              |
| Jugement automatique des actions       | [Mode auto](https://claude.com/blog/auto-mode-default-in-claude-code), par défaut                                                                               | Politiques d'approbation                                                                                  |
| Hooks avant exécution                  | [Oui](https://code.claude.com/docs/en/hooks). Laissent passer en cas d'erreur, sauf `onFailure: "block"`                                                        | [Oui](https://learn.chatgpt.com/docs/hooks). Laissent passer en cas d'erreur, pas de réponse « demander » |
| Télémétrie                             | [OpenTelemetry](https://code.claude.com/docs/en/monitoring-usage)                                                                                               | OpenTelemetry                                                                                             |

Hawkeye n'apporte donc rien en lançant des agents. Il apporte ce qu'aucun d'eux n'offre : **une même politique pour plusieurs agents, un journal vérifiable hors de leur portée, et un état de session qui relie des actions entre elles**.

## Concurrents proches

[Agent Governance Toolkit de Microsoft](https://opensource.microsoft.com/blog/2026/04/02/introducing-the-agent-governance-toolkit/), [agent-risk-guard](https://github.com/satan9394/agent-risk-guard), [agent-guardrails](https://github.com/roboticforce/agent-guardrails). Lus par leurs pages de présentation, non testés : je n'affirme pas que Hawkeye fait mieux.

## Les 5 améliorations retenues

| Rang | Amélioration                                                                            | Impact | Effort | Pourquoi                                                                     |
| ---- | --------------------------------------------------------------------------------------- | ------ | ------ | ---------------------------------------------------------------------------- |
| 1    | Analyser les commandes au lieu de chercher du texte, avec un score expliqué             | Élevé  | Moyen  | 40 attaques sur 104 arrêtées avant, et 17 commandes normales sur 80 bloquées |
| 2    | Bloquer quand Hawkeye tombe, et rendre ses réglages inaccessibles à l'agent et au dépôt | Élevé  | Faible | Les hooks laissent passer par défaut ; CVE citées plus haut                  |
| 3    | Relier les actions d'une session : trio dangereux, injection suivie d'une action        | Élevé  | Moyen  | Seule défense qui tienne quand le texte de l'injection n'est pas reconnu     |
| 4    | Proxy MCP qui fige la définition des outils                                             | Moyen  | Moyen  | Les agents ne détectent pas un outil modifié après approbation               |
| 5    | Vérification OSV avant installation d'un paquet                                         | Moyen  | Faible | La liste locale livrée ne suit pas le rythme des signalements                |

Écartés : modèle de langage comme juge (coût, latence, contournable, et le mode auto le fait déjà), bac à sable maison (les agents en ont un), SBOM de session.
