# Herald

[Herald](https://github.com/iwinties/herald) affiche des notifications, des
questions et des caméras par-dessus ce que votre TV diffuse. Cette intégration
permet à vos scènes Gladys de l'utiliser. Tout reste sur votre réseau local.

Il vous faut Herald sur chaque TV, et un Gladys qui peut joindre la TV sur le
port 7979. Pour les TV Samsung et LG,
[l'intégration Herald Installer](https://github.com/iwinties/gladys-herald-installer)
installe Herald sur la TV pour vous.

## Appairer une TV

1. Allumez la TV et ouvrez-y Herald une fois.
2. Dans l'onglet **Configuration**, cliquez sur **1. Afficher un code
   d'appairage**. Laissez l'adresse vide pour que Gladys cherche la TV. Si aucune
   n'est trouvée, saisissez l'adresse de la TV, par exemple `192.168.1.20`.
3. Comparez les 16 caractères affichés par Gladys avec ceux de la TV. S'ils sont
   différents, arrêtez : un autre appareil a répondu.
4. Saisissez le code à 6 chiffres avec **2. Saisir le code**, dans les deux
   minutes.
5. Ajoutez la TV depuis l'onglet **Découverte**, pour pouvoir la choisir dans vos
   scènes.

Si la TV ne peut pas afficher de code par-dessus les autres applications, ouvrez
le code d'appairage dans Herald sur la TV, puis reprenez à l'étape 4.

## Sur votre tableau de bord

Modifiez un tableau de bord et ajoutez le widget **Message sur la TV** de Herald. Il
indique si chaque TV est allumée, lui envoie un message, et active ou arrête Ne pas
déranger.

Choisissez une TV dans les paramètres du widget, ou laissez vide pour utiliser toutes les
TV appairées. Avec plusieurs TV, vous en choisissez alors une à chaque message. Avec une
seule TV, il n'y a rien à choisir.

Un message s'affiche à l'écran, il n'est pas prononcé. Quand Ne pas déranger est activé, le
formulaire propose une case de plus pour afficher le message malgré tout.

## Dans vos scènes

| Action                                     | Effet                                                            |
| ------------------------------------------ | ---------------------------------------------------------------- |
| **Afficher une notification sur la TV**    | Un titre, un message, une icône ou image, et jusqu'à 2 boutons   |
| **Poser une question sur la TV**           | Attend une réponse pendant 110 secondes au maximum               |
| **Afficher une caméra sur la TV**          | Diffuse une caméra en direct, ou affiche une image               |
| **Afficher plusieurs caméras sur la TV**   | Jusqu'à 4 caméras en direct côte à côte                          |
| **Afficher un statut sur la TV**           | Une petite ligne dans un coin, avec un compte à rebours si voulu |
| **Retirer un statut de la TV**             | Un statut par son nom, ou tous                                   |
| **Parler sur la TV**                       | Dit un texte avec la voix de la TV                               |
| **Jouer un son sur la TV**                 | Joue un son à partir de son adresse                              |
| **Arrêter le son de Herald sur la TV**     | Arrête la voix ou le son                                         |
| **Fermer les notifications de la TV**      | Retire les notifications et caméras affichées par Gladys         |
| **Ouvrir une application sur la TV** (Pro) | Par son nom sur la TV, son package, ou un lien                   |
| **Contrôler la lecture sur la TV** (Pro)   | Lecture, pause, suivant, etc.                                    |

Laissez **TV** vide pour utiliser toutes les TV appairées. Si une TV est éteinte,
les autres reçoivent quand même la notification.

Les actions marquées Pro nécessitent [Herald Pro](https://herald.tbrkr.co/#pro) sur la
TV. Sans lui, une TV affiche aussi 3 statuts au maximum.

### Utiliser une réponse

**Poser une question sur la TV** renvoie un **numéro de la réponse** : 1 ou 2, et
0 si personne n'a répondu. Ajoutez ensuite **Condition sur variables**, et comparez
ce numéro.

### Réagir à la télécommande

- **Bouton pressé sur la TV** lance une scène quand quelqu'un appuie sur un bouton d'une
  notification ou d'une caméra. Saisissez le texte exact du bouton pour ne réagir qu'à
  celui-ci. Un appui est ignoré si Gladys a perdu le contact avec la TV pendant plus
  d'une minute, ou si l'intégration a redémarré depuis l'envoi de la notification.
- **Touche de la télécommande pressée** (Pro) lance une scène depuis une touche de la
  télécommande. Apprenez d'abord la touche dans Herald sur la TV, et laissez-la envoyer
  un événement. Certaines TV ont besoin de
  [l'extension Herald Remote Keys](https://github.com/iwinties/herald/blob/main/docs/SETUP.md#herald-remote-keys-add-on).

## Caméras

### Caméras en direct

La TV lit elle-même la caméra : elle doit donc pouvoir joindre son adresse.

1. Dans l'onglet **Configuration**, utilisez **Enregistrer une caméra** : un nom,
   l'adresse, et son type.
2. Dans vos scènes, saisissez ce nom comme **Caméra**.

L'adresse et son mot de passe restent alors dans l'intégration. Vous pouvez aussi saisir
une adresse dans la scène, mais toute personne qui peut modifier vos scènes peut la lire.

| Type                           | Exemple d'adresse                                   |
| ------------------------------ | --------------------------------------------------- |
| **RTSP, HLS ou fichier vidéo** | `rtsp://utilisateur:motdepasse@192.168.1.30/stream` |
| **WebRTC (WHEP)**              | `http://192.168.1.30:8889/camera/whep`              |
| **MJPEG**                      | `http://utilisateur:motdepasse@192.168.1.30/mjpeg`  |
| **Image rafraîchie**           | `http://utilisateur:motdepasse@192.168.1.30/image`  |

### Les caméras de Gladys

Gladys ne partage pas la vidéo en direct de ses caméras avec les intégrations, mais une
scène peut envoyer leur dernière image :

1. Ajoutez l'action **Récupérer le dernier état**, et choisissez l'**Image** de la caméra.
2. Ajoutez ensuite **Afficher une notification sur la TV** ou **Afficher une caméra sur la
   TV**.
3. Dans **Image** ou **Caméra**, insérez la variable de la caméra, puis remplacez
   `last_value` par `last_value_string`. Par exemple `{{0.0.last_value_string}}`.

C'est la dernière image enregistrée par Gladys, pas une nouvelle : son âge dépend de la
fréquence à laquelle Gladys rafraîchit la caméra. **Elle est aussi envoyée quand la caméra
est désactivée dans Gladys**, telle qu'elle était avant.

### Tester une caméra

Dans l'onglet **Configuration**, **Tester une caméra** affiche une caméra enregistrée sur la
TV pendant une dizaine de secondes, puis indique si la TV a réussi à la lire. Sinon, l'action
donne la raison et ce que la TV sait de la vidéo. L'adresse de la caméra ne figure pas dans
cette réponse : vous pouvez la copier pour demander de l'aide.

Si l'image arrive tard ou s'arrête sur une TV LG, réglez l'intervalle entre images clés
(aussi appelé I-frame ou GOP) sur 1 ou 2 secondes dans les réglages de la caméra. Avec 10
secondes, la vue en direct échoue.

## L'appareil TV

Chaque TV a :

- **Screen** (écran) : allumé ou éteint. Une TV qui ne répond pas est considérée comme
  éteinte.
- **Do Not Disturb** (Ne pas déranger) : à activer ou désactiver depuis Gladys. Seules les
  notifications critiques sont alors affichées.
- **Speaker** (haut-parleur) : permet de choisir la TV dans l'action Gladys **Parler sur
  une enceinte**, qui utilise la voix de Gladys. Elle nécessite Gladys Plus ou une
  intégration de synthèse vocale. Le volume de cette action n'est pas utilisé.

Le bouton **Annoncer** que Gladys affiche pour le haut-parleur fait parler la TV : Gladys ne
donne à Herald que le son, pas le texte. Pour afficher un texte, utilisez le widget
**Message sur la TV** ou l'action de scène **Afficher une notification sur la TV**. Quand Ne
pas déranger est activé, la TV refuse l'annonce, et Gladys indique que l'appareil est
peut-être injoignable.

Gladys donne à ces trois commandes un seul nom pour toutes les langues, en anglais. Vous
pouvez les renommer là où se modifie le widget **Appareils**.

## En cas de problème

- **Aucune nouvelle TV trouvée** : ouvrez Herald sur la TV et réessayez, ou saisissez
  l'adresse à la main. Une TV sur un autre réseau ou VLAN n'est pas trouvée
  automatiquement.
- **La TV n'a pas répondu** : vérifiez qu'elle est allumée et que Herald est actif.
- **La TV n'accepte plus Gladys** : Gladys a été retiré dans Herald. Appairez-la à
  nouveau.
- **Une caméra reste noire** : la TV doit pouvoir joindre la caméra et lire sa vidéo.
  Essayez un autre type : MJPEG et les images rafraîchies fonctionnent sur toutes les TV.
- **Une caméra s'affiche un instant, puis « Live view unavailable »** : mettez Herald à jour
  sur la TV, puis utilisez **Tester une caméra** pour lire la raison.
- **La caméra est vide** : la variable doit se terminer par `last_value_string`.
- **Rien ne s'affiche** : Herald ignore les notifications quand l'écran est éteint,
  et en mode Ne pas déranger sauf si la priorité est critique. Une nouvelle
  notification peut aussi attendre que la précédente quitte l'écran.
