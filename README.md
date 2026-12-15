# Edge Switch : la souris Logitech passe d'un PC à l'autre par le bord de l'écran

| PC | Connexion de la Lift | Canal | Bord qui déclenche | Bascule vers |
|---|---|---|---|---|
| Linux (GNOME, Wayland) | Bluetooth | 2 | **gauche** (réglable) | canal 1 |
| Windows | récepteur Logi Bolt | 1 | **droit** (réglable) | canal 2 |

Pour basculer, pousse le pointeur contre le bord et garde-le collé environ ¼ de seconde. Ensuite, le pointeur est décalé de 150 px vers l'intérieur. Ainsi, au retour de la souris, il n'est pas déjà collé au bord.

Chaque PC ne gère que son propre bord : quand la souris est sur l'autre PC, le script local ne voit rien bouger. Les deux PC n'ont donc pas besoin de communiquer entre eux.

## Fichiers

- `lift_switch.py` : envoie à la souris la commande Logitech « Change Host » (HID++). Ce fichier est commun aux deux PC.
- `linux/` : extension GNOME Shell, avec sa fenêtre de réglages (`prefs.js`). Sous Wayland, seule une extension peut lire la position du pointeur.
- `windows/` : script Python lancé au démarrage, sans fenêtre. Avec `--settings`, il ouvre la fenêtre de réglages.

## Installation sous Linux

```bash
./linux/install.sh
```

Déconnecte-toi puis reconnecte-toi (Wayland l'impose pour une nouvelle extension), puis :

```bash
gnome-extensions enable edge-switch@local
```

Journal : `journalctl -f -o cat /usr/bin/gnome-shell | grep edge-switch`

## Installation sous Windows

Logi Options+ n'est pas nécessaire. Copie tout le dossier `edge-switch` sur le PC Windows, connecte la souris sur le canal 1, puis double-clique sur `windows\install_windows.bat`.

L'installeur utilise le premier outil Python qu'il trouve, dans cet ordre :

| Ordre | Outil | Installation de `hidapi` | Lancement au démarrage |
|---|---|---|---|
| 1 | [uv](https://docs.astral.sh/uv/), installable sans droits administrateur | automatique : il est déclaré dans le script | `uvw run` (sans fenêtre) |
| 2 | `py` (lanceur Python de python.org) | `py -m pip install --user hidapi` | `pythonw` |
| 3 | `python` | `python -m pip install --user hidapi` | `pythonw` |

Ensuite, il copie les fichiers dans `%LOCALAPPDATA%\edge-switch`, teste la souris, crée le lancement au démarrage et démarre le script. Si le script tourne déjà, un deuxième lancement ne fait rien.

Journal : `%LOCALAPPDATA%\edge-switch\edge-switch.log`

## Tester sans basculer

```bash
python3 lift_switch.py --probe     # sous Windows : uv run (ou py) lift_switch.py --probe
```

Affiche la souris trouvée et le canal actuel, sans rien changer.

## Réglages

Chaque PC a sa propre fenêtre de réglages :
- **Linux** : application *Extensions* > Edge Switch > ⚙, ou `gnome-extensions prefs edge-switch@local`. Les changements s'appliquent tout de suite.
- **Windows** : menu Démarrer > *Edge Switch - Reglages*. Si PowerShell est bloqué sur ton poste, le raccourci n'est pas créé : lance alors `%LOCALAPPDATA%\edge-switch\reglages.cmd`. Après *Enregistrer*, le script applique les réglages dans la seconde.

| Réglage | Rôle |
|---|---|
| Bord de l'écran | gauche, droite, haut ou bas |
| Canal de l'autre PC | numéro Easy-Switch (1 à 3) |
| Délai avant bascule | temps à rester collé au bord (50 à 2000 ms) |
| Capturer la frappe | voir ci-dessous |
| Tester la souris | vérifie que la souris est trouvée, sans changer de canal |

## Capture de la frappe quand la souris est sur l'autre PC

Fini de taper sur le mauvais clavier. Le clavier n'est **pas désactivé** : quand la souris part vers l'autre PC par le bord de l'écran, une petite fenêtre s'affiche en bas à droite et reçoit la frappe. Chaque caractère y apparaît sous forme de point (•••), pour ne pas afficher un mot de passe. Rien n'est enregistré : seul le nombre de caractères est compté.

Le clavier revient aux applications quand :
- tu appuies sur **Échap** ;
- tu cliques (sur la fenêtre, ou n'importe où sous Linux) ;
- la souris revient sur ce PC et bouge. Sous Windows, un mouvement du pavé tactile suffit aussi.

Si quelque chose tourne mal, le clavier revient quand même. Sous Linux, désactiver l'extension rend le clavier. Sous Windows, si le script plante ou se bloque, Windows retire de lui-même le détournement. Ctrl+Alt+Suppr marche toujours.

La capture n'a lieu qu'après une bascule par le bord. Avec le bouton Easy-Switch, rien n'est capturé. Pour couper la capture, décoche l'option dans les réglages.

**PC d'entreprise :** côté Windows, la capture passe par un « hook clavier », le même mécanisme qu'utilisent les raccourcis globaux. Certains antivirus d'entreprise le signalent, car un enregistreur de frappe utilise aussi ce mécanisme. Si ton poste le refuse, le journal indique « hook clavier refusé » et la bascule de la souris continue de fonctionner.

## Si ça ne marche pas

- **Linux, « introuvable »** : `/dev/hidrawN` doit être accessible sans être root. Les règles udev de Solaar s'en occupent, et c'est déjà le cas sur ce PC.
- **Windows, Logi Options+** : il peut garder la main sur le récepteur. Si `--probe` échoue, quitte Options+ et réessaie. Coupe aussi Logitech Flow s'il est activé.
- **Basculement trop sensible ou trop lent** : change le délai dans les réglages.

## Licence

[GPL-3.0-or-later](LICENSE).

Projet indépendant, sans lien avec Logitech. « Logitech », « Lift », « Logi Bolt », « Easy-Switch » et « Logi Options+ » sont des marques de Logitech.
