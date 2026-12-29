# Essai de Hawkeye sur ce Mac

But : décider après **une semaine** de travail normal si Hawkeye reste, ou si le dépôt est archivé.

Pendant l'essai, les réglages ne changent pas. Travaille normalement : une semaine sans agent ne dit rien.

## Démarrer

1. Ferme les agents : leurs hooks utilisent ce dossier, et il va être reconstruit.
2. Arrête le serveur avec Ctrl+C dans son terminal.
3. Puis :

```bash
cd ~/Developer/hawkeye
pnpm install && pnpm build
node packages/cli/dist/index.js doctor
node packages/cli/dist/index.js serve
```

Le tableau de bord n'est pas obligatoire : les hooks protègent sans lui, et `hawkeye approve` répond dans un terminal.

## Noter chaque soir

Deux minutes. Remplis `notes/essai.md`, une copie de ce fichier que git ignore : tes notes décrivent ton Mac, et ce dépôt est public.

| À noter                                                       | Où le lire               | 1   | 2   | 3   | 4   | 5   | 6   | 7   |
| ------------------------------------------------------------- | ------------------------ | --- | --- | --- | --- | --- | --- | --- |
| Refus **utiles** : tu aurais dit non                          | Activity                 |     |     |     |     |     |     |     |
| Refus **à tort** : tu aurais dit oui en lisant la commande    | Activity                 |     |     |     |     |     |     |     |
| Minutes perdues à cause de Hawkeye                            | de mémoire               |     |     |     |     |     |     |     |
| Approuvé au moins une fois **sans lire en entier**, oui / non | de mémoire, sans tricher |     |     |     |     |     |     |     |

`node packages/cli/dist/index.js journal report --days 1` résume la journée.

Pour chaque refus à tort, note la commande et la règle. Sans cela, il ne peut pas être corrigé. Attendus, à compter quand même :

- la session durcie après la lecture du code de Hawkeye : règle gardée volontairement ;
- un script qui efface un fichier choisi par une variable et cite aussi un chemin sensible : il reste refusé.

## Arrêter tout de suite

Un seul suffit :

- le journal est signalé comme modifié alors que tu n'y as pas touché ;
- un refus à tort t'empêche de travailler plus de 30 minutes ;
- un secret apparaît en clair dans une page de Hawkeye.

Les hooks se retirent avec `node packages/cli/dist/index.js hooks uninstall`.

## Décider après sept jours

Ces seuils sont des choix, pas des mesures. Change-les **avant** de commencer, jamais après avoir vu les chiffres.

| Résultat                                                                            | Décision                                                                                 |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Au moins un refus utile, et 10 minutes perdues au plus sur les trois derniers jours | **Il reste**                                                                             |
| Au moins un refus utile, mais une ou deux règles font presque toutes les erreurs    | On corrige ces règles, puis trois jours de plus, une seule fois                          |
| Aucun refus utile                                                                   | **On archive le dépôt**, sans l'effacer, et on retire les hooks                          |
| Tu as commencé à approuver sans lire                                                | **On le retire.** Une protection qu'on approuve sans lire est pire que pas de protection |

## Ce que l'essai ne prouve pas

Une semaine calme ne dit pas que Hawkeye arrêterait une attaque : elle mesure le bruit, le coût et l'utilité de tous les jours. La détection se mesure à part, avec les listes d'attaques, et ces listes connaissent déjà leurs réponses.
