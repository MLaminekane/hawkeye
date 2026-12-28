# Phase 0 : vérifier que quelqu'un en veut

## Ce qui est prêt

- [site/index.html](../site/index.html) : la page d'accueil. Un seul fichier, rien n'est chargé d'ailleurs.
- [site/demo.mp4](../site/demo.mp4) : 31 secondes, sans son. Les textes à l'écran sont les vraies sorties, sur un cluster simulé.
- Pour les refaire après un changement : `pnpm build && node scripts/demo/record.mjs && node scripts/demo/video.mjs`

## Avant de mettre la page en ligne

1. Publier `hawkeye-ai` 0.4.0 : la page donne des commandes que la version 0.3.2 de npm ne connaît pas.
2. Fusionner dans `main` : la page renvoie vers `docs/INTRUSION.md` sur cette branche.
3. Essayer les shims sur un vrai cluster et un vrai compte de test.
4. Choisir la liste d'attente. Le bouton ouvre un ticket GitHub **public**. C'est simple et ça marche sans serveur, mais des équipes de sécurité refuseront de se nommer en public. Un formulaire privé demande un service, donc une décision de ta part.

## Voix de la vidéo

À lire sur les images, en anglais. 70 mots environ, sans se presser.

| Temps | À l'image                   | Voix                                                                                         |
| ----- | --------------------------- | -------------------------------------------------------------------------------------------- |
| 0 s   | An agent has your cluster.  | An AI agent has access to your cluster. What may it touch?                                   |
| 3 s   | `kubectl delete namespace…` | It tries to delete production.                                                               |
| 5 s   | Six objects would go        | Hawkeye holds the command, and shows what would go: six objects, with a secret and a volume. |
| 13 s  | Lea refuses                 | A person looks, and refuses.                                                                 |
| 18 s  | The agent gets the reason   | The agent gets the reason, and is told not to work around it.                                |
| 22 s  | Signed export, checked      | The record is signed. Anybody can check it.                                                  |
| 28 s  | End card                    | Hawkeye decides what agents may touch.                                                       |

## Dix conversations

**Qui.** Cinq personnes plateforme ou SRE, trois en sécurité, deux qui dirigent une équipe où des agents ont déjà un accès à l'infrastructure. Pas d'amis, et personne à qui Hawkeye a déjà été vendu.

**Règle.** Vingt-cinq minutes sur ce qu'ils ont fait, cinq sur Hawkeye. Ne montre la démo qu'à la fin. Une opinion (« j'utiliserais ça ») ne compte pas, un fait compte.

### Script, en anglais

1. Do agents run commands on your infrastructure today? Which ones, started by whom?
2. Tell me about the last time one changed something. What did you check before, and after?
3. What can they reach right now that you would rather they could not? Why is it still like that?
4. Has an agent, or a script, broken something? What happened in the next hour?
5. Who says yes before a change in production? How long does it take? When do people skip it?
6. If I asked what an agent did last Tuesday, how would you answer me?
7. What have you already tried: read-only roles, a sandbox, a gateway, a rule in the prompt? What was wrong with it?
8. What did you spend on this in the last year, in money or in days?

Then the video, without a word. Then:

9. What did you just see? (Their words, not yours.)
10. What would stop you from putting this on one staging cluster next week? Who else has to agree?

**Demande de fin.** Pas « ça t'intéresse ? » mais : « On l'installe ensemble mardi en mode observation sur votre staging ? » La réponse à cette phrase est le résultat de l'entretien.

### À noter tout de suite après

| Champ                                                    | Pourquoi                           |
| -------------------------------------------------------- | ---------------------------------- |
| Un agent a-t-il déjà un accès en écriture ? (oui ou non) | Le problème existe-t-il chez eux ? |
| Dernier incident, avec sa date                           | Fait, pas crainte                  |
| Ce qu'ils utilisent aujourd'hui                          | Le vrai concurrent                 |
| Phrase exacte qui décrit le problème                     | Texte de la page                   |
| Accepte une installation, avec une date                  | Seul signal qui compte             |

## Continuer ou arrêter

À regarder six semaines après la mise en ligne.

| Mesure                                   | Continuer | Arrêter ou changer                            |
| ---------------------------------------- | --------- | --------------------------------------------- |
| Pilotes qui l'ont installé et le gardent | 3         | 0 après dix conversations                     |
| Liste d'attente                          | 50        | moins de 15                                   |
| Équipe partenaire sur un staging réel    | 1         | aucune                                        |
| Entretiens où un agent a un accès réel   | 5 sur 10  | 2 ou moins : le marché n'est pas encore là    |
| Pilotes passés de `observe` à `enforce`  | 1         | aucun : ils aiment le journal, pas le blocage |

Les trois premières cibles viennent de ton cahier des charges. Les seuils d'arrêt et les deux dernières lignes sont ma proposition.

La dernière ligne dit quel produit vendre. Si personne n'active le blocage, la valeur est la boîte noire, et la suite du plan change.
