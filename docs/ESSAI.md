# Essai de Hawkeye sur ce Mac

But : décider si Hawkeye reste actif. Une journée d'abord, puis une semaine si la journée est bonne.

Pendant l'essai, **rien ne change dans les réglages** : pas de politique qui bloque, pas de service permanent, pas d'adresse d'alerte. Le moniteur lit et signale. Les hooks des agents, eux, refusent déjà : leurs refus se comptent aussi.

## Démarrer

1. Ferme les agents : leurs hooks utilisent ce dossier, et il va être reconstruit.
2. Arrête le serveur avec Ctrl+C dans son terminal.
3. Puis :

```bash
cd ~/Developer/hawkeye
git merge --ff-only review/metrics-coverage
pnpm install && pnpm build
node packages/cli/dist/index.js serve
```

4. Dans le tableau de bord, page de la surveillance, clique sur **Look now**. Lis « To look at » et « Programs ». Note le résultat : c'est le point de départ.
5. Dans un deuxième terminal, qui reste ouvert :

```bash
cd ~/Developer/hawkeye
time node packages/cli/dist/index.js monitor
```

`time` affiche le processeur utilisé, outils du système compris, quand tu arrêtes avec Ctrl+C.

6. Attends deux minutes, puis fais le **signal de contrôle** dans un troisième terminal. C'est un serveur vide, sans données :

```bash
node -e 'require("http").createServer().listen(48123); setTimeout(() => process.exit(), 60000)'
```

« node accepts connections on port 48123 » doit apparaître en moins d'une minute, en gravité basse. S'il n'apparaît pas, l'essai ne mesure rien : arrête et corrige d'abord. Refais ce signal chaque jour avec un autre port, entre 48124 et 48199.

Travaille ensuite normalement. Un essai sans agent, sans build et sans navigateur ne dit rien.

## Noter chaque jour

Cinq minutes, le soir, avant d'arrêter le moniteur. Remplis `notes/essai.md`, une copie de ce fichier que git ignore : tes chiffres décrivent ton Mac, et ce dépôt est public.

| À noter                                                       | Où le lire                                                             | Jour 1 | 2   | 3   | 4   | 5   | 6   | 7   |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- | ------ | --- | --- | --- | --- | --- | --- |
| Moniteur : heure de début, heure d'arrêt                      | ta montre                                                              |        |     |     |     |     |     |     |
| Veilles du Mac, de … à …                                      | « When nobody watched, 7 days », corrigé de mémoire                    |        |     |     |     |     |     |     |
| Temps surveillé, en %                                         | « What is seen, and what is not »                                      |        |     |     |     |     |     |     |
| Signal de contrôle vu, en secondes                            | « To look at »                                                         |        |     |     |     |     |     |     |
| Alertes hautes ou critiques, **vraies**                       | « To look at »                                                         |        |     |     |     |     |     |     |
| Alertes hautes ou critiques, **fausses**                      | « To look at »                                                         |        |     |     |     |     |     |     |
| Alertes moyennes ou basses inutiles                           | « To look at »                                                         |        |     |     |     |     |     |     |
| Alertes que tu n'as pas comprises                             | de mémoire                                                             |        |     |     |     |     |     |     |
| Refus de l'agent, **justifiés**                               | page Journal, ou `node packages/cli/dist/index.js journal list -n 200` |        |     |     |     |     |     |     |
| Refus de l'agent, **à tort**                                  | au même endroit                                                        |        |     |     |     |     |     |     |
| Questions sur un effacement                                   | page Approvals                                                         |        |     |     |     |     |     |     |
| Approuvé au moins une fois **sans lire en entier**, oui / non | de mémoire, sans tricher                                               |        |     |     |     |     |     |     |
| Minutes perdues à cause de Hawkeye                            | de mémoire                                                             |        |     |     |     |     |     |     |
| Processeur du moniteur, en %                                  | la ligne de `time`, à l'arrêt                                          |        |     |     |     |     |     |     |
| Une chose utile apprise grâce à lui                           | une phrase, ou « rien »                                                |        |     |     |     |     |     |     |

`node packages/cli/dist/index.js journal report --days 1` résume la journée.

Le pourcentage de temps surveillé exclut déjà les veilles, mais il porte sur les dernières 24 heures, ou depuis la toute première lecture : l'heure de début dit s'il contient du temps d'avant l'essai. Un moniteur relancé après une veille la compte comme un arrêt : tes notes tranchent.

Un seul « oui » à l'approbation sans lire ne fait pas échouer la journée. S'il revient deux soirs, tu as commencé à approuver sans lire : c'est la dernière ligne de la décision.

## Compter un faux positif

- **Fausse alerte** : l'alerte est haute ou critique et la chose était normale. Une même cause compte une fois par jour, même si elle revient dix fois.
- **Refus à tort** : tu aurais dit oui en lisant la commande. Un refus que tu trouves gênant mais juste n'en est pas un.
- **Doute** : si tu ne sais pas après deux minutes, note « pas comprise ». Ne la range pas dans les fausses.
- **Une exception ne l'efface pas.** Tu peux dire qu'une chose est normale ici, mais compte-la d'abord.

Pour chaque erreur, note la règle, la commande ou le programme, et ce que tu faisais. Sans cela, elle ne peut pas être corrigée.

Attendues, à compter quand même :

- un programme lancé depuis un dossier temporaire qui se connecte (un build, un installateur) ;
- un serveur de développement qui ouvre un port, en gravité basse ;
- la session durcie après la lecture du code de Hawkeye : règle gardée volontairement ;
- un script qui efface un fichier choisi par une variable et cite aussi un chemin sensible : il reste refusé.

## Arrêter tout de suite

Un seul suffit :

- le journal est signalé comme modifié alors que tu n'y as pas touché ;
- le moniteur s'arrête seul deux fois ;
- un refus à tort t'empêche de travailler plus de 30 minutes ;
- un secret apparaît en clair dans une page de Hawkeye.

Pour arrêter : Ctrl+C dans les deux terminaux. Rien ne redémarre seul. Les hooks restent actifs ; ils se retirent avec `node packages/cli/dist/index.js hooks uninstall`.

## Décider

Ces seuils sont des choix, pas des mesures. Change-les **avant** de commencer, jamais après avoir vu les chiffres.

### Après la première journée

| Critère                             | Continuer une semaine |
| ----------------------------------- | --------------------- |
| Temps surveillé, hors veille du Mac | 95 % ou plus          |
| Signal de contrôle                  | vu en moins de 60 s   |
| Fausses alertes hautes ou critiques | 3 au plus             |
| Refus à tort                        | 2 au plus             |
| Alertes pas comprises               | 2 au plus             |
| Processeur du moniteur              | 5 % d'un cœur au plus |

Un critère manqué : on corrige sa cause, puis on refait une journée. Trois ou plus : l'essai s'arrête.

### Après sept jours

| Résultat                                                                                                                                                                        | Décision                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Les trois derniers jours : 1 fausse alerte par jour au plus, 1 refus à tort en tout au plus, 10 minutes perdues en tout au plus. **Et** au moins une chose utile sur la semaine | **Il reste.** On peut alors parler du service permanent                                  |
| Le bruit est acceptable, mais le moniteur n'a rien appris d'utile                                                                                                               | **On garde les hooks, on arrête le moniteur**                                            |
| Une ou deux règles font presque toutes les erreurs                                                                                                                              | On corrige ces règles, puis trois jours de plus, une seule fois                          |
| Le reste, ou tu as commencé à approuver sans lire                                                                                                                               | **On le retire.** Une protection qu'on approuve sans lire est pire que pas de protection |

« Utile » veut dire : une action dangereuse arrêtée, un programme ou un accès que tu ne connaissais pas et que tu as retiré, ou un réglage que tu as corrigé. Une alerte exacte sur une chose que tu savais déjà ne compte pas.

## Ce que l'essai ne prouve pas

Une semaine calme ne dit pas que Hawkeye arrêterait une attaque : elle mesure le bruit, le coût et l'utilité de tous les jours. La détection se mesure à part, avec les listes d'attaques, et ces listes connaissent déjà leurs réponses. Hawkeye ne détecte ni tous les programmes malveillants, ni toutes les failles inconnues.
