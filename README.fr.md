<p align="center"><img src=".github/assets/openpeas-icon.png" width="112" alt="Icône de l’app OpenPeas : deux petits pois côte à côte dans un carré vert"></p>

<h1 align="center">OpenPeas</h1>

<p align="center"><strong>L’assistant IA idéal, c’est l’ordinateur que vous avez déjà.</strong></p>

<p align="center">Faites travailler votre ordinateur : votre clone IA décroche des clients, chiffre le travail et le mène à bien. Vous êtes payé.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0 for the apps, AGPL-3.0 for the server" src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20AGPL--3.0-blue"></a>
  <a href="https://github.com/OpenPeas/openpeas/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/OpenPeas/openpeas"></a>
  <img alt="Platforms: iOS, macOS" src="https://img.shields.io/badge/platforms-iOS%20%7C%20macOS-lightgrey">
  <a href="https://github.com/OpenPeas/openpeas/discussions"><img alt="GitHub Discussions" src="https://img.shields.io/github/discussions/OpenPeas/openpeas"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-Hans.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <strong>Français</strong> · <a href="README.es.md">Español</a></p>

<p align="center">
  <a href="https://openpeas.com/fr/">Site web</a> ·
  <a href="#démarrage-rapide">Télécharger</a> ·
  <a href="docs/">Documentation</a> ·
  <a href="#héberger-le-serveur-vous-même">Auto-hébergement</a>
</p>

<p align="center"><a href="https://apps.apple.com/app/openpeas/id6842396885"><img src=".github/assets/app-store-fr.svg" height="44" alt="Télécharger dans l’App Store"></a>&nbsp;&nbsp;<a href="https://openpeas.com/fr/download/"><img src=".github/assets/mac-download-fr.svg" height="44" alt="Télécharger OpenPeas pour Mac"></a></p>

<p align="center"><img src=".github/assets/hero-clone-accept.gif" width="830" alt="Wendy scanne votre code et demande à votre clone une page de commande pour sa boulangerie. Le clone fait un devis de 1 620 $ d’après votre grille tarifaire et elle accepte. Vous touchez Voir puis Accepter sur votre téléphone, Claude Code commence à le construire sur votre Mac, et le téléphone suit l’avancement de 0/4 à 2/4"></p>

**OpenPeas est un clone IA open source qui travaille pour vous et vous fait gagner de l’argent. Les personnes qui vous contactent parlent d’abord à votre clone : il comprend ce qu’elles veulent, fait un devis d’après votre grille tarifaire et prépare le travail. Touchez « Accepter » sur votre téléphone, et Claude Code se met au travail sur votre ordinateur. Depuis votre téléphone, vous faites aussi avancer toutes les fenêtres Claude Code de votre ordinateur : vous lancez des tâches, suivez leur avancement et prenez les décisions. Et vous pouvez confier des tâches à vos contacts, et eux à vous.** OpenPeas est un produit indépendant, qui n’est pas conçu par Anthropic.

OpenPeas se compose d’une app iPhone et d’une app Mac. Claude Code tourne sur votre Mac, avec votre propre compte ; l’app Mac fait le lien entre votre téléphone et vos fenêtres (sessions) Claude Code. Vos données restent sur votre ordinateur, sans passer par un ordinateur dans le cloud : le téléphone et le serveur ne transportent que des messages chiffrés. L’app mobile, l’app Mac, le plugin Claude Code et le serveur sont tous open source, et vous pouvez héberger le serveur vous-même.

## Pourquoi OpenPeas

Vos fichiers, vos logiciels, vos idées et votre travail en cours sont déjà sur votre ordinateur. Avec OpenPeas, vous confiez le travail à l’IA directement sur cette machine :

- **Il vous apporte du travail.** Votre clone numérique connaît vos habitudes, votre travail, votre activité et vos tarifs. On peut lui écrire à toute heure grâce à un simple lien : il vous présente, comprend ce qu’on attend de vous et fait un devis d’après votre grille tarifaire (le devis précise qu’il doit être confirmé par vous). C’est vous qui décidez de ce qui part.
- **Votre ordinateur fait le travail.** Acceptez une mission, ou dites ce que vous voulez sur votre téléphone : une fenêtre Claude Code s’ouvre sur votre ordinateur pour s’en charger. Une tâche ou dix, tout avance en même temps.
- **Quand il faut décider, c’est vous qu’on vient chercher.** Les demandes d’autorisation, les questions et les plans de toutes vos fenêtres arrivent dans une seule liste sur votre téléphone. Un simple toucher suffit pour répondre, sans jongler entre les fenêtres.
- **Confier des tâches entre personnes.** Discutez avec vos contacts et confiez-leur une tâche. L’IA intervient des deux côtés : elle précise ce qui est attendu, le travail revient une fois terminé, et vous le vérifiez point par point.

<p align="center"><img src=".github/assets/many-windows-one-list.gif" width="800" alt="Trois fenêtres Claude Code s’arrêtent chacune pour poser une question, et toutes arrivent dans la même liste sur le téléphone"></p>

> [!TIP]
> **À qui ça s’adresse :** les freelances, studios et petites entreprises qui veulent qu’un clone IA accueille leurs clients et que leur ordinateur fasse le travail ; et les personnes qui veulent faire de Claude Code leur assistant IA, directement sur leur ordinateur, et continuer d’avancer loin de leur bureau.
> **À qui ça ne s’adresse pas :** si vous n’utilisez qu’une session à la fois et voulez seulement y jeter un œil de temps en temps, le [Remote Control](https://code.claude.com/docs/en/remote-control) d’Anthropic suffit. Pas besoin d’installer une app de plus.

## Ce que vous pouvez faire depuis votre téléphone

Depuis votre téléphone, vous pouvez confier du travail à Claude Code, répondre aux demandes d’autorisation de chaque fenêtre, voir où en est chaque tâche et ce qu’il y a à faire aujourd’hui, mais aussi discuter avec vos contacts et leur confier des tâches. Tout cela fonctionne aussi dans l’app Mac, et les deux affichent toujours la même chose : répondez d’un côté, l’autre suit aussitôt.

### Confier une tâche à Claude Code depuis votre téléphone

Dites en une phrase ce que vous voulez, puis choisissez un projet. OpenPeas ouvre une fenêtre Claude Code sur votre ordinateur pour s’en charger, sur une branche à part par défaut. Les modes sont ceux de Claude Code : **Auto**, **Manual**, **Accept edits**, **Plan** et **Bypass permissions**. Par défaut, c’est celui que vous avez choisi la dernière fois, et vous pouvez en changer à tout moment après le lancement. Vous pouvez aussi choisir le modèle et le niveau de réflexion (**Effort**) de cette tâche. L’écran affiche toujours ceux qui seront utilisés (par défaut, votre dernier choix) ; une fois la tâche lancée, vous pouvez encore les modifier depuis la vue détaillée de la tâche, pour celle-ci uniquement.

<p align="center"><img src=".github/assets/start-task-from-phone.gif" width="300" alt="Lancer une tâche Claude Code depuis le téléphone : projet tigers-carpool, mode Auto, vous écrivez ce qu’il faut faire, touchez Envoyer, et la tâche démarre sur le Mac"></p>

### Toutes les demandes d’autorisation, dans une seule liste

Les demandes d’autorisation, les questions et les plans à valider de toutes vos fenêtres arrivent dans une seule liste : **Action requise**. Chaque carte indique de quelle fenêtre elle vient et ce qu’elle veut faire, avec la commande en entier. Touchez **Autoriser** ou **Refuser**, et la fenêtre reprend ; la même carte disparaît au même moment sur votre Mac. Quand une fenêtre vous attend, vous recevez une notification, qui n’en dévoile jamais le contenu.

<p align="center"><img src=".github/assets/ask-and-plan.gif" width="300" alt="Sur le téléphone, vous répondez à la question d’une fenêtre Claude Code (60 requêtes par minute pour les utilisateurs gratuits) et la carte se replie ; puis vous ouvrez le plan écrit par une autre fenêtre et l’approuvez"></p>

### Voir où en est chaque tâche

Chaque tâche indique ce qu’elle est en train de faire, où elle en est et quels fichiers elle a modifiés. Quand Claude demande s’il peut fusionner ou publier, vous répondez depuis votre téléphone. Laissez tourner une longue tâche pendant la nuit, et regardez le résultat le matin, sans sortir du lit.

<p align="center"><img src=".github/assets/task-steps.gif" width="300" alt="La liste d’étapes d’une tâche sur le téléphone : une étape se coche, la suivante commence, et 2/5 devient 3/5"></p>

### Savoir quoi faire aujourd’hui

Tout en bas de l’accueil, vous trouvez les suggestions du jour : jusqu’à 10, tirées de votre travail récent, les 3 plus importantes en premier. Chacune explique pourquoi. Rien ne démarre tant que vous n’avez pas touché **Lancer**. Chaque suggestion propose aussi **Plus tard** (elle passe dans **Pour plus tard** et y reste jusqu’à ce que vous vous en occupiez) et **Ignorer** ; quand Claude ne peut pas aider, **Lancer** devient **C’est fait**. Les suggestions gagnent en justesse avec le temps : le bouton que vous avez touché, la raison choisie si vous en donnez une (par exemple **Pas juste**) et la phrase écrite dans **Dire à Claude** sont transmis à Claude la fois suivante. Claude en tire aussi quelques habitudes, regroupées dans **Vos habitudes**, que vous pouvez consulter et supprimer dans les réglages. [Comment il apprend de vos retours](https://openpeas.com/learn/make-claude-code-learn-from-feedback) (en anglais). Ce qu’il vous reste de vos quotas sur 5 heures et sur 7 jours s’affiche toujours en haut de l’accueil.

<p align="center"><img src=".github/assets/today-start.gif" width="300" alt="Les suggestions du jour, tout en bas de l’accueil du téléphone : vous touchez Lancer sur la première (comprendre pourquoi le paiement est devenu 2,7 fois plus lent), une nouvelle tâche s’ouvre déjà rédigée, et elle démarre dès l’envoi"></p>

### Répondre depuis la Dynamic Island et l’écran verrouillé

Quand une décision vous attend, OpenPeas apparaît dans la Dynamic Island et sur l’écran verrouillé de l’iPhone. Appuyez longuement, puis touchez **Autoriser** ou **Refuser**, sans ouvrir l’app. L’écran verrouillé n’affiche que le nombre de demandes en attente et **Ouvrir**, jamais leur contenu.

<p align="center"><img src=".github/assets/dynamic-island-allow.gif" width="300" alt="Hors de l’app, la Dynamic Island indique 3 demandes en attente. Un appui long, Autoriser sur l’envoi vers TestFlight, et il en reste 2 : la suivante est une question"></p>

### Envoyer une capture d’écran, ou arrêter une tâche

Envoyez à une fenêtre une photo, une capture d’écran, une vidéo ou n’importe quel fichier, jusqu’à 100 Mo. La fenêtre a pour consigne de le regarder seulement, sans le modifier ni le supprimer. Touchez **■ Arrêter**, et la tâche s’arrête sur votre ordinateur, commandes en arrière-plan comprises. Pas envie de taper ? Touchez le micro et parlez : le texte arrive dans le champ de message, et vous le relisez avant de l’envoyer.

<p align="center"><img src=".github/assets/send-screenshot-to-window.gif" width="300" alt="Dans la tâche du widget, vous envoyez une capture d’écran depuis le téléphone : à 18 h, le widget de l’écran d’accueil affiche toujours le repas de la veille. La capture arrive sur le Mac, Claude la regarde et explique pourquoi l’actualisation de 16 h n’a pas eu lieu"></p>

### Discuter avec vos collègues et leur confier une tâche

Ajoutez quelqu’un par son adresse e-mail ou en scannant son code. Une fois qu’il a accepté, vous pouvez discuter, échanger photos et fichiers, et vous confier des tâches. Dites en une phrase ce que vous voulez : l’IA de votre propre ordinateur regarde le projet, vous pose d’abord ses questions, puis rédige une consigne accompagnée de critères de fin (ce qui doit être fait pour considérer la tâche terminée). Rien ne part avant que vous l’ayez relue. Une fois que la personne a touché **Accepter**, c’est Claude Code, sur son Mac, qui fait le travail ; une fois le travail rendu, vous le vérifiez point par point. Vous pouvez aussi ajouter un contact à une tâche : sur le téléphone ou dans le terminal Claude Code, tapez `@` suivi de son nom, et le message part à cette personne, pas à Claude.

Les contacts sont disponibles sur le téléphone et sur le Mac ; la rédaction des consignes et le travail lui-même se font sur le Mac.

<p align="center"><img src=".github/assets/contacts-entrust.gif" width="300" alt="Dans la conversation avec Jordan Reed, l’IA de votre Mac a rédigé une consigne : masquer dans la liste de courses ce qui est déjà dans le placard, avec les critères de fin. Vous la relisez et l’envoyez à Jordan ; quand Jordan rend le travail, vous le vérifiez point par point, chaque point ayant déjà été contrôlé par votre IA"></p>

### Laisser votre clone accueillir les personnes qui vous contactent

Donnez un lien : `openpeas.com/u/` suivi du nom de votre choix. On peut alors vous écrire depuis un navigateur, sans installer d’app. Votre clone est l’IA de votre Mac, et il répond d’après ce que vous lui avez dit. Il vous montre d’abord la réponse qu’il a préparée : elle ne part que quand vous touchez **Envoyer**. Les visiteurs sont prévenus qu’ils parlent à une IA, et vous voyez toute la conversation. Tout se règle sur le Mac, dans **Réglages** › **Votre clone**. Ces conversations sur le web ne sont pas chiffrées de bout en bout : [ce que cela veut dire](#ce-que-le-serveur-voit-et-ne-voit-pas).

<p align="center"><img src=".github/assets/clone-reply.gif" width="300" alt="Quelqu’un arrive par votre lien web et demande si le site peut être en ligne le week-end prochain. Votre clone a préparé une réponse, qui ne part que quand vous touchez Envoyer"></p>

### Sur votre Mac : toutes vos fenêtres Claude Code dans la barre des menus

OpenPeas se loge dans la barre des menus du Mac. Quand une décision vous attend, l’icône indique combien ; cliquez pour répondre. La fenêtre principale montre le code modifié par chaque tâche et rassemble tous les réglages. Tant que vous êtes devant l’ordinateur, votre téléphone reste silencieux ; il ne vous prévient qu’une fois que vous vous êtes éloigné. Sur le Mac, les notifications n’affichent que le nom de la tâche : vous pouvez partager votre écran sans crainte.

<p align="center"><img src=".github/assets/mac-menu-bar.gif" width="800" alt="Sur le Mac, la notification « Ship 2.4 to TestFlight needs you » s’affiche et l’icône OpenPeas de la barre des menus passe à 3. Vous ouvrez la petite fenêtre de la barre des menus, cliquez sur Autoriser pour l’envoi, et il en reste 2"></p>

<p align="center"><img src=".github/assets/mac-main-window.gif" width="800" alt="La fenêtre principale d’OpenPeas sur le Mac : vous cliquez sur Autoriser sur une carte à gauche, et le terminal Claude Code de cette tâche, à droite, reprend"></p>

**Léger pour votre Mac.** Avec 23 fenêtres Claude Code ouvertes et seulement l’icône dans la barre des menus, l’interface d’OpenPeas utilise environ 0 % de CPU et 22 Mo de mémoire, et son service en arrière-plan environ 2,6 % de CPU et 46 Mo. Seuls les changements circulent entre les deux, les fenêtres masquées cessent de se rafraîchir, et les gros contenus, comme les lignes modifiées par une tâche, ne se chargent qu’à l’ouverture. Les tests fixent des limites de temps de réponse et de mémoire : une modification qui rend OpenPeas plus lent ou plus lourd ne passe pas.

Le détail de chaque fonction : [les fonctionnalités sur le site](https://openpeas.com/features/) (en anglais).

## Comment fonctionne OpenPeas

OpenPeas relie votre téléphone aux fenêtres Claude Code de votre ordinateur par un relais chiffré de bout en bout. Claude Code tourne toujours sur votre propre ordinateur, avec votre propre compte. OpenPeas y ajoute quatre composants, chacun avec un rôle bien précis.

```mermaid
flowchart LR
    phone["Phone app<br/>iPhone · iPad"]
    relay["Relay<br/>MQTT over WebSocket<br/>ciphertext only"]
    core["OpenPeas for Mac<br/>Rust core<br/>book of record"]
    plugin["OpenPeas plugin<br/>loaded in every window"]
    cc["Claude Code windows<br/>desktop app or terminal"]

    phone <-->|end-to-end encrypted| relay
    relay <-->|outbound connection only| core
    core <-->|local socket| plugin
    plugin <--> cc
```

| Composant | Son rôle | Ce qu’il ne fait jamais |
|---|---|---|
| **Fenêtres Claude Code** | Font le travail sur votre ordinateur, comme d’habitude. | — |
| **Plugin** | Tourne dans chaque fenêtre Claude Code. Indique ce que fait la fenêtre et lui transmet vos réponses. | Détenir des clés, ou répondre à votre place. Si l’app Mac ne répond pas, il s’efface et Claude Code vous pose la question sur l’ordinateur. |
| **App Mac** | Le registre : toutes les fenêtres, tâches, cartes et réglages y sont inscrits. Elle se connecte au relais, chiffre et déchiffre, et ouvre les nouvelles fenêtres Claude Code. Un cœur écrit en Rust tourne en arrière-plan ; une interface en Swift affiche la petite fenêtre de la barre des menus et la fenêtre principale. | Envoyer au serveur quoi que ce soit de lisible. |
| **Relais** | Transporte les messages chiffrés entre votre téléphone et votre Mac, et entre vous et vos contacts ; gère les comptes et les notifications. | Lire ces messages. Il n’a pas les clés. |
| **App mobile** | Affiche ce que dit l’app Mac et renvoie vos réponses. Conserve vos conversations avec vos contacts. | Décider quoi que ce soit à la place de vos fenêtres. |

**Une seule source de vérité pour chaque chose.** L’app Mac tient le registre, le plugin rapporte et exécute, le relais transmet, le téléphone affiche et envoie. Si votre téléphone et votre Mac répondent en même temps à la même carte, la première réponse arrivée au registre l’emporte, et l’autre côté indique qui l’a traitée.

**Les contacts sont la seule chose que le téléphone stocke lui-même.** Un message entre deux personnes est chiffré séparément pour chacun des appareils du destinataire, puis attend dans une boîte aux lettres sur le serveur. Votre téléphone envoie et reçoit lui-même ces messages et les garde dans une base chiffrée, que votre Mac soit allumé ou non. Rédiger une consigne, vérifier un travail rendu ou préparer les réponses du clone demande le Mac, parce que c’est là que tourne Claude.

**Ce qui se passe quand vous touchez « Autoriser » sur votre téléphone :**

```mermaid
sequenceDiagram
    autonumber
    participant P as Phone app
    participant R as Relay
    participant M as OpenPeas for Mac
    participant W as Claude Code window
    W->>M: Permission prompt (through the plugin)
    M->>R: Encrypted card
    R->>P: Encrypted card, plus a push with fixed text
    P->>P: Decrypt and show the card
    P->>R: Encrypted "Allow", with an ID and an expiry time
    R->>M: Forwarded unchanged
    M->>M: Decrypt, check it's not expired or a repeat, record it
    M->>W: Allow (through the plugin)
    M->>R: Encrypted update: card handled
    R->>P: The card disappears on the phone
```

**Votre code ne quitte jamais votre ordinateur.** Le téléphone et le serveur ne transportent que des messages. C’est aussi pour cela que votre Mac doit être allumé, éveillé et connecté pour que votre téléphone puisse le joindre. Pendant qu’une tâche tourne, OpenPeas empêche le Mac de se mettre en veille (s’il est refermé, il se met quand même en veille).

Conception complète : [docs/architecture.md](docs/architecture.md) (en anglais). Format des messages et vecteurs de test : [docs/protocol.md](docs/protocol.md) (en anglais). La version pour tout le monde : [comment fonctionne OpenPeas](https://openpeas.com/fr/open-source#how-it-works).

## Sécurité et confidentialité

OpenPeas chiffre de bout en bout, ne touche jamais à vos identifiants Claude et ne considère jamais une absence de réponse comme un accord. Valider une commande sur votre téléphone, c’est l’exécuter sur votre ordinateur. OpenPeas s’en tient donc à trois règles : n’utiliser que des interfaces documentées, vous laisser les décisions importantes, et empêcher quiconque de se faire passer pour vous.

### Chiffrement de bout en bout

<p align="center"><img src=".github/assets/end-to-end-encryption.gif" width="800" alt="Un message est chiffré sur le téléphone, traverse le serveur OpenPeas sous forme de suite de caractères illisible, et n’est déchiffré qu’en arrivant sur le Mac"></p>

- **Uniquement des algorithmes standard, rien de maison :** échange de clés X25519, avec HKDF-SHA256 et AES-256-GCM. Chaque appareil signe avec Ed25519.
- **Les clés privées ne quittent jamais l’appareil.** Elles sont stockées dans le trousseau d’iOS ou de macOS et ne passent jamais par le serveur.
- **Le serveur ne peut pas remplacer le chiffrement.** Le code de chiffrement est livré avec l’app ; il n’est jamais téléchargé depuis le serveur. Pour ce que vous échangez entre vos appareils ou avec vos contacts, le code du serveur ne contient tout simplement rien qui permette de le déchiffrer.
- **Pas de rejeu possible.** Chaque commande porte un identifiant et une heure. Elle s’exécute au plus une fois, et jamais une fois expirée.
- **Même chose entre contacts.** Chaque appareil possède un jeu de clés à part pour les échanges avec d’autres personnes. Votre compte signe la liste de vos appareils : un appareil ajouté à votre insu n’est pas reconnu par vos contacts. Quand vous ajoutez quelqu’un en scannant son code, l’app vérifie aussi que le serveur n’a pas remplacé ses clés.

Source : [`crates/crypto`](crates/crypto). Le téléphone applique le même schéma en TypeScript, et les deux côtés sont vérifiés avec les mêmes vecteurs de test, dans [`docs/protocol/vectors/`](docs/protocol/vectors/).

### Association et nouveaux téléphones

- **Un scan pour connecter.** Le Mac affiche un code QR qui contient sa clé publique. Scannez-le avec l’app mobile, et ce Mac rejoint votre compte. Le code change toutes les 5 minutes. Une fois l’association faite, le Mac affiche le compte auquel il est lié ; si ce n’est pas le vôtre, cliquez sur **Ce n’est pas moi, déconnecter**.
- **Un mot de passe volé ne suffit pas.** Quand un nouveau téléphone se connecte à votre compte, il ne peut utiliser votre Mac qu’après que vous avez cliqué sur **Autoriser** devant ce Mac. Avant cela, les deux écrans affichent le même nombre à 6 chiffres, pour que vous puissiez comparer. Ce réglage, **Nouveaux téléphones : mon accord**, est activé par défaut.
- **Retirez n’importe quel appareil depuis n’importe quel autre.** Un téléphone retiré est déconnecté sur-le-champ.

<p align="center"><img src=".github/assets/new-phone-six-digit-check.gif" width="800" alt="Un nouveau téléphone vient de se connecter : le Mac vous demande si vous l’autorisez, et les deux affichent le même nombre à 6 chiffres à comparer"></p>

> [!NOTE]
> **Là où vous faites encore confiance au serveur.** Le chiffrement de bout en bout protège le contenu des messages. Mais dans deux cas d’association, la clé publique vient encore du serveur : si vous désactivez **Nouveaux téléphones : mon accord**, et quand un nouveau Mac rejoint le compte alors que les autres téléphones du compte y restent autorisés. Ces téléphones peuvent alors utiliser ce Mac sans avoir scanné eux-mêmes son code. Dès qu’un téléphone a lui-même scanné le code QR d’un Mac, il ne dépend plus du serveur pour la clé publique de ce Mac. Si vous ne voulez faire aucune confiance à notre serveur, [hébergez le vôtre](#héberger-le-serveur-vous-même).

### Ce que le serveur voit et ne voit pas

| Ce que le serveur stocke | Ce que le serveur ne voit pas |
|---|---|
| Votre e-mail de connexion (stocké chiffré) et votre méthode de connexion | Votre code et vos modifications |
| Les appareils de votre compte et leurs clés publiques | Les commandes que vos fenêtres veulent exécuter |
| Les jetons d’appareil utilisés pour les notifications | Vos conversations avec Claude |
| Les messages pas encore remis : chiffrés, supprimés dès leur remise, conservés 7 jours au plus | Les photos et fichiers que vous envoyez à une fenêtre |
| Quand vous vous êtes connecté, avez ajouté un appareil ou êtes passé en ligne | Vos suggestions du jour, et vos retours sur elles |
| Votre mot de passe, uniquement sous forme de hachage scrypt | Votre compte et vos identifiants Claude |
| Qui sont vos contacts, quand vous échangez avec eux et en quel volume | Ce que vous écrivez, envoyez et confiez à vos contacts dans l’app, ainsi que le nom et la photo que vous leur montrez |
| Si vous avez choisi une adresse publique pour votre clone : ce nom, votre nom public, votre photo et votre présentation | Ce que votre clone sait de vous, et ce qu’il retient des personnes qui vous contactent. Tout cela reste sur votre Mac |
| Les conversations avec un clone sur le web et leurs fichiers, chiffrés avec une clé que détient le serveur lui-même | |

Les notifications classiques ne contiennent que des phrases fixes, comme « 2 demandes vous attendent » ou « Vous avez un nouveau message ». Jamais de nom de projet, de commande ni de nom de fichier, et on ne peut rien valider directement depuis une notification classique.

> [!IMPORTANT]
> **Première exception : la Dynamic Island et l’écran verrouillé.** Quand l’app n’est pas ouverte, seul le service de notifications d’Apple peut les mettre à jour. Quelques courts textes passent donc en clair par Apple et par notre relais de notifications : le nom de la tâche, le nom de l’ordinateur, une ligne qui dit ce que vous devez décider, et les 60 premiers caractères environ de la commande. Une commande qui semble contenir un mot de passe, une clé ou un jeton n’est pas envoyée du tout, pas un seul caractère. Les commandes complètes, le code, les plans, les conversations et les fichiers ne passent jamais par une notification. Vous pouvez désactiver cela dans l’onglet **Moi** de l’app ; sur un serveur auto-hébergé, l’administrateur peut le désactiver pour tout le monde.

<p align="center"><img src=".github/assets/dynamic-island-what-is-shown.png" width="800" alt="La Dynamic Island déployée : à gauche, les courts textes qui passent en clair par Apple et par le relais de notifications ; à droite, ce qui n’entre jamais dans une notification"></p>

> [!IMPORTANT]
> **Deuxième exception : la saisie vocale.** Pour écrire en parlant, l’enregistrement doit d’abord être transformé en texte ; cette étape n’est donc pas chiffrée de bout en bout. L’enregistrement passe par notre serveur jusqu’à Soniox, un service de reconnaissance vocale. Notre serveur ne le garde en mémoire que le temps de la transcription, sans jamais l’écrire sur disque ni dans les journaux ; Soniox le supprime dès la transcription terminée et ne s’en sert pas pour entraîner ses modèles. Votre ordinateur ne reçoit que le texte, chiffré comme tout ce que vous tapez. Si vous vous contentez de taper, rien de tout cela n’a lieu. Un serveur auto-hébergé peut utiliser un autre service, ou désactiver la voix.

> [!IMPORTANT]
> **Troisième exception : discuter avec un clone sur le web.** Un navigateur ne peut pas garder des clés comme le fait l’app : ces conversations ne sont donc pas chiffrées de bout en bout. Le serveur les stocke chiffrées, mais c’est lui qui détient la clé, et il peut donc les lire. C’est ce qui permet à chacun de rouvrir la conversation depuis n’importe quel navigateur. Il en va de même pour les fichiers remis dans ces conversations. Si vous ne choisissez jamais d’adresse publique et n’écrivez jamais au clone de quelqu’un, cette exception ne vous concerne pas ; les conversations entre contacts dans l’app n’en font jamais partie.

### Uniquement les interfaces documentées de Claude Code

OpenPeas se connecte à Claude Code uniquement par les moyens documentés par Anthropic. Vous gardez votre propre compte et un Claude Code non modifié.

| Ce que fait OpenPeas | L’interface documentée utilisée |
|---|---|
| Savoir ce que fait chaque fenêtre et lui transmettre vos réponses | [Plugins](https://code.claude.com/docs/en/plugins), [mods](https://code.claude.com/docs/en/plugins/mods/overview) et [hooks](https://code.claude.com/docs/en/hooks) |
| Lister les fenêtres en cours | `claude agents --json` ([Agent view](https://code.claude.com/docs/en/agent-view)) |
| Lancer une nouvelle tâche depuis votre téléphone | `claude --bg --name` (la première ligne de ce que vous écrivez devient le nom de la session, y compris dans l’app de bureau) |
| Afficher la conversation des tâches lancées avant l’installation d’OpenPeas quand vous les ouvrez ; connaître les modèles, les commandes slash intégrées et les agents disponibles dans votre Claude Code | L’[Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) intégré à l’app Mac (puces Apple) : `listSessions`, `getSessionMessages` (lu seulement à l’ouverture d’une tâche, jamais stocké), `supportedModels`, `supportedCommands`, `supportedAgents` |
| Suggestions du jour | Votre propre Claude Code, lancé avec [`claude -p`](https://code.claude.com/docs/en/headless) quand vous vous êtes éloigné du Mac depuis un moment ; il puise dans votre propre forfait Claude. Activé par défaut, désactivable. À chaque passage, il reçoit votre travail récent, **Vos habitudes** et ce que vous avez fait des suggestions sur les 30 derniers jours, le tout conservé uniquement sur votre Mac |
| Rédiger une consigne, vérifier un travail rendu, préparer les réponses du clone | Toujours `claude -p`, sur votre propre forfait Claude, avec tous les outils désactivés : il ne voit que le texte qu’on lui donne |

<sub>Liens vérifiés le 10 novembre 2026 (documentation en anglais).</sub>

**OpenPeas ne fait jamais ceci :**

- lire, stocker ou transmettre vos identifiants Claude ;
- utiliser des interfaces non documentées, ou lire les fichiers internes de Claude Code ;
- cliquer à votre place dans l’interface de Claude Code ;
- appeler lui-même un modèle d’IA (seule exception : transformer votre voix en texte, voir plus haut) ;
- ajouter son propre interrupteur « ignorer toutes les autorisations » (Bypass permissions est un mode officiel de Claude Code, qu’il faut d’abord activer dans Claude).

**Jamais dans vos pattes.** Les règles d’autorisation que vous avez définies dans Claude Code s’appliquent en premier ; votre téléphone n’est sollicité que si rien n’a tranché. Si OpenPeas est fermé, en panne ou hors ligne, Claude Code vous pose la question sur l’ordinateur, comme d’habitude. Une demande restée sans réponse n’est jamais considérée comme acceptée.

### Modes d’autorisation

Les modes d’autorisation d’OpenPeas sont exactement ceux de Claude Code, avec les mêmes noms et le même sens : **Auto** (Claude Code décide lui-même ce qui passe), **Manual** (il vous demande avant toute modification), **Accept edits** (les modifications de fichiers passent sans question, le reste vous est demandé), **Plan** (il propose d’abord un plan, et n’agit qu’une fois que vous l’avez accepté) et **Bypass permissions** (aucune question ; à activer d’abord dans Claude). Une nouvelle tâche reprend le mode que vous avez choisi la dernière fois ; si vous n’en avez jamais choisi, celui de la fenêtre la plus récente de cet ordinateur, et à défaut Auto. Une fois la tâche lancée, vous pouvez en changer à tout moment, sur le téléphone comme sur le Mac : c’est le mode de la fenêtre elle-même, sur l’ordinateur, qui change.

OpenPeas ne refuse aucune commande de lui-même et n’ajoute aucune limite : ce qui passe ou non dépend de Claude Code et de vos propres règles d’autorisation. Ce qui doit vous être demandé arrive sur votre téléphone.

Signaler une vulnérabilité : [SECURITY.md](SECURITY.md) (en anglais). Modèle de sécurité complet : [docs/security-model.md](docs/security-model.md) (en anglais). La version pour tout le monde : les pages [Sécurité](https://openpeas.com/fr/security) et [Confidentialité](https://openpeas.com/fr/privacy) du site.

## Comparé aux autres solutions

Pour faire avancer depuis votre téléphone de nombreuses fenêtres Claude Code sur un Mac, avec en plus un clone qui accueille les gens à votre place et des tâches à confier à vos contacts, choisissez OpenPeas. Pour une seule session, le Remote Control d’Anthropic est plus simple. Voici comment se comparent les solutions courantes.

| | OpenPeas | [Remote Control](https://code.claude.com/docs/en/remote-control) | [Happy](https://github.com/slopus/happy) | SSH + tmux |
|---|---|---|---|---|
| **Édité par** | Indépendant, open source | Anthropic | Indépendant, open source (MIT) | Vous l’assemblez vous-même |
| **À installer** | L’app mobile et l’app Mac | Rien de plus : l’app Claude ou un navigateur | L’app mobile et l’outil en ligne de commande `happy` | Une app SSH sur le téléphone, tmux, et un moyen de joindre votre ordinateur (un VPN, par exemple) |
| **Quelles sessions** | Toutes les fenêtres Claude Code de votre Mac, app de bureau ou terminal | Celles où vous l’activez (`/remote-control`, ou pour toutes dans `/config`) | Celles lancées avec `happy claude` dans un terminal | Celles qui tournent dans tmux |
| **Beaucoup de fenêtres à la fois** | Une seule liste **Action requise** pour toutes | Le mode serveur gère jusqu’à 32 sessions à la fois ; sinon, à activer session par session | Non documenté | Un terminal à la fois |
| **Notification quand une fenêtre vous attend** | Oui | Oui | Non précisé dans le README | Non |
| **Suggestions du jour** | Oui | Non | Non | Non |
| **Clone numérique, contacts et tâches confiées** | Oui | Non | Non | Non |
| **Par où passent vos données** | Chiffrées de bout en bout, par notre relais ou le vôtre | Par l’API d’Anthropic, en TLS ; pendant la connexion, la conversation est stockée sur les serveurs d’Anthropic | Chiffrées de bout en bout, par le relais de Happy | Directement vers votre ordinateur, en SSH |
| **Serveur auto-hébergeable** | Oui | Non | Oui (serveur relais dans le dépôt) | Inutile |
| **Autres agents de code** | Non, Claude Code uniquement | Non | Oui, dont Codex | Tout ce qui tourne dans un terminal |
| **Ordinateurs** | Mac uniquement dans la première version | Partout où tourne Claude Code | Partout où tourne `happy` | Toute machine accessible en SSH |

**Lequel choisir ?**

- **Une seule session, de temps en temps :** prenez **Remote Control**. Il est fait par Anthropic, rien à installer en plus, et vous avez peut-être déjà l’app Claude sur votre téléphone.
- **Tout garder en main, sans aucun tiers :** **SSH + tmux** marche partout, mais vous tapez dans un terminal sur un petit écran, sans notifications.
- **Faire de Claude Code, sur votre Mac, votre assistant IA, qui avance même quand vous n’êtes pas là, avec un clone et des contacts :** c’est exactement le rôle d’**OpenPeas**. Il tourne sur Mac (un client Windows est prévu), pas sur Linux, et ne fonctionne qu’avec Claude Code.

<sub>Les informations sur les autres outils viennent de leur propre documentation et de leur README, vérifiées le 10 novembre 2026. Si quelque chose n’est plus à jour, merci d’[ouvrir une issue](https://github.com/OpenPeas/openpeas/issues). Comparatifs détaillés (en anglais) : [avec Remote Control](https://openpeas.com/compare/couchship-vs-claude-code-remote-control), [avec Happy](https://openpeas.com/compare/couchship-vs-happy), [avec SSH + tmux](https://openpeas.com/compare/couchship-vs-ssh-tmux).</sub>

## Démarrage rapide

Trois étapes, environ 5 minutes, sans fichier de configuration à modifier ni outil de développement à installer.

1. **Installez l’app mobile et connectez-vous.** Téléchargez « OpenPeas » sur l’[App Store](https://apps.apple.com/app/openpeas/id6842396885). Connectez-vous avec Apple, Google ou une adresse e-mail. C’est un compte OpenPeas, pas votre compte Claude.
2. **Installez OpenPeas sur votre Mac.** [Téléchargez-le](https://openpeas.com/fr/download) et ouvrez-le. Il affiche ce qu’il va ajouter à Claude Code ; cliquez sur **Ajouter**. Aucune connexion n’est nécessaire sur le Mac.
3. **Scannez le code affiché sur votre Mac.** Dans l’app mobile, touchez **Scanner** et scannez le code QR du Mac. C’est tout.

Vous préférez commencer sans téléphone ? Après **Ajouter**, choisissez **Utiliser d’abord sur ce Mac** : toutes vos fenêtres et toutes les décisions à prendre s’affichent tout de suite sur le Mac. Vous connecterez un téléphone quand vous voudrez, avec **Connecter le téléphone**, dans la fenêtre principale, la petite fenêtre de la barre des menus, **Réglages** › **Téléphones et ordinateurs** ou le menu OpenPeas.

Les fenêtres Claude Code déjà ouvertes avant l’installation d’OpenPeas doivent être rouvertes une fois pour profiter de toutes les fonctions. OpenPeas vous indique lesquelles.

| Il vous faut | Version |
|---|---|
| iPhone et iPad | iOS 15.1 ou version ultérieure. La Dynamic Island et l’écran verrouillé demandent iOS 17.2 ou version ultérieure. Sur iPad, c’est la même app, qui s’adapte à la taille de l’écran. |
| Mac | macOS 14 ou version ultérieure, puce Apple ou processeur Intel |
| Claude Code | 2.1.317 ou version ultérieure, app de bureau ou terminal, connecté avec votre propre compte |

L’app Mac n’est pas sur le Mac App Store, car les apps qui y sont distribuées ne peuvent pas lancer Claude Code. Elle est signée et notariée par Apple, et se met à jour toute seule.

Guides pas à pas (en anglais) : [installer sur Mac](https://openpeas.com/guides/install-mac), [associer votre téléphone](https://openpeas.com/guides/pair-phone), [votre première tâche](https://openpeas.com/guides/first-task).

## Héberger le serveur vous-même

Vous pouvez héberger vous-même le serveur OpenPeas. C’est le même code que celui que nous faisons tourner, et un seul fichier `docker compose` suffit à le lancer. Vos comptes et vos messages restent sur votre propre machine : votre téléphone et votre Mac se connectent à votre serveur, pas au nôtre.

```mermaid
flowchart LR
    subgraph yours["Your server (docker compose)"]
        account["Account service<br/>Node"]
        db[("PostgreSQL")]
        mqtt["Mosquitto<br/>MQTT broker"]
        s3[("Local volume or S3<br/>encrypted file parts")]
        account --- db
        account --- mqtt
        account --- s3
    end
    smtp["Your SMTP server<br/>sign-in emails"]
    push["OpenPeas push relay<br/>push tokens, no messages"]
    apns["Apple push service"]
    phone["Phone app"] <-->|end-to-end encrypted| mqtt
    mac["OpenPeas for Mac"] <-->|end-to-end encrypted| mqtt
    account --> smtp
    account -->|push type only| push --> apns
```

```sh
git clone https://github.com/OpenPeas/openpeas.git && cd openpeas/deploy
cp .env.example .env                    # your domain, an email for the HTTPS certificate, your SMTP server
docker compose up -d                    # HTTPS (Caddy), account service, PostgreSQL, relay, admin console
docker compose exec account couchship-admin create alice   # the first admin for https://your-domain/admin
```

**Connecter vos appareils à votre serveur.**

- **Mac :** saisissez l’adresse de votre serveur dans les réglages d’OpenPeas. Le code QR contient ensuite cette adresse.
- **Téléphone :** sur l’écran de connexion, touchez **Utiliser mon propre serveur** et scannez le code du Mac. Rien à taper.

<p align="center"><img src=".github/assets/use-your-own-server.gif" width="800" alt="Sur l’écran de connexion du téléphone, vous touchez Utiliser mon propre serveur et scannez le code du Mac : l’adresse du serveur auto-hébergé est reprise automatiquement, sans rien taper"></p>

**Les notifications passent toujours par notre relais.** Apple n’accepte que les notifications signées par l’éditeur de l’app : un serveur auto-hébergé ne peut donc pas les envoyer directement. Le relais est gratuit, jusqu’à 10 000 notifications par jour et par serveur (écrivez-nous s’il vous en faut plus). Il ne stocke que ce qui sert aux notifications (identifiants d’appareil, plateforme et jetons de notification, y compris ceux de la Dynamic Island, plus des compteurs contre les abus), jamais les messages ; la durée de conservation de chaque élément figure dans la [politique de confidentialité](https://openpeas.com/legal/privacy-policy) (en anglais). Les textes de l’écran verrouillé décrits plus haut passent aussi par lui ; désactivez-les dans la configuration de votre serveur, et seul le nombre de demandes sera envoyé.

**Rien à configurer pour les contacts.** Dès que le serveur tourne, la messagerie et les tâches confiées fonctionnent. Pour les conversations avec un clone sur le web, il faut d’abord donner au serveur trois clés qui lui sont propres : les commandes sont dans la [section 3.5 du guide](docs/self-hosting.md#35-contacts-and-clones) (en anglais).

**Console d’administration.** Votre serveur est livré avec une console web : rechercher, désactiver ou supprimer des comptes, retirer des appareils, changer la limite d’appareils, retirer une page créée par un clone ou l’adresse publique d’un clone, et voir le nombre d’inscriptions et d’ordinateurs en ligne. Les administrateurs ne peuvent pas lire les messages, ni valider des commandes à la place d’un utilisateur. Chacune de leurs actions est enregistrée, sans possibilité de la modifier.

<p align="center"><img src=".github/assets/admin-console.png" width="800" alt="La console d’administration d’un serveur auto-hébergé : le détail d’un compte et ses appareils, sans aucun contenu de message nulle part"></p>

Le serveur est sous licence AGPL-3.0. Guide complet, sauvegardes et mises à jour : [docs/self-hosting.md](docs/self-hosting.md) (en anglais), et le [guide d’auto-hébergement sur le site](https://openpeas.com/guides/self-host-server) (en anglais).

## Organisation du dépôt et technologies

Ce dépôt contient toutes les parties d’OpenPeas : l’app mobile en React Native, l’app Mac en Swift, le cœur en Rust, le plugin Claude Code en TypeScript et le serveur en Node.

| Chemin | Ce que c’est | Technologies |
|---|---|---|
| [`apps/mobile`](apps/mobile) | L’app mobile, pour iPhone et iPad | TypeScript, React Native ; Swift pour le widget de la Dynamic Island |
| [`apps/desktop/mac`](apps/desktop/mac) | L’app Mac : petite fenêtre de la barre des menus, fenêtre principale, association, notifications. Elle affiche ce que dit le cœur | Swift, SwiftUI, AppKit |
| [`crates/core`](crates/core) | Le programme d’arrière-plan de l’ordinateur : stockage, connexion au relais et au service de comptes, connexions locales avec le plugin et l’interface, lancement de Claude Code | Rust |
| [`crates/ledger`](crates/ledger) | Le registre et ses règles : fenêtres, tâches, cartes, versions. Aucune E/S | Rust |
| [`crates/crypto`](crates/crypto) | Enveloppes chiffrées de bout en bout, signatures des appareils, vérifications d’association | Rust, RustCrypto |
| [`crates/protocol`](crates/protocol) | Tous les messages échangés entre les parties | Rust |
| [`plugin`](plugin) | Le plugin Claude Code, chargé dans chaque fenêtre | TypeScript |
| [`packages/protocol`](packages/protocol) | Les types TypeScript partagés par le plugin et l’app mobile | TypeScript |
| [`services/account`](services/account) | Comptes, association, identifiants du relais, morceaux de fichiers chiffrés, notifications, boîtes aux lettres entre contacts, conversations avec un clone sur le web | TypeScript (Node), PostgreSQL, Mosquitto |
| [`services/push-relay`](services/push-relay) | Le relais de notifications par lequel chaque serveur passe pour joindre Apple ; il stocke les jetons de notification, jamais les messages | TypeScript (Node), PostgreSQL |
| [`apps/admin`](apps/admin) | Les pages de la console d’administration, servies par le service de comptes sous `/admin` | HTML, JavaScript |
| [`deploy`](deploy) | Docker Compose pour l’auto-hébergement : proxy HTTPS, base de données sauvegardée, relais, supervision | Docker Compose |
| [`docs`](docs) | Architecture, modèle de sécurité, protocole, auto-hébergement (en anglais) | Markdown |

```mermaid
flowchart BT
    protocol["crates/protocol"]
    tsproto["packages/protocol<br/>TypeScript types"]
    crypto["crates/crypto"]
    ledger["crates/ledger<br/>pure rules, no I/O"]
    core["crates/core<br/>all I/O on the computer"]
    mac["apps/desktop/mac<br/>draws only"]
    plugin["plugin<br/>no keys"]
    mobile["apps/mobile"]
    ledger --> protocol
    core --> ledger
    core --> crypto
    core --> protocol
    plugin --> tsproto
    mobile --> tsproto
    mac -.->|local socket| core
    plugin -.->|local socket| core
```

Ces règles sont imposées par le graphe de dépendances, pas par la bonne volonté :

- `protocol` ne dépend d’aucune autre de nos parties ; toutes les autres parlent à travers lui.
- `ledger` est pur : des événements en entrée, un état en sortie. Chaque règle se teste seule, sans Claude Code, sans téléphone et sans relais.
- Toutes les E/S de l’ordinateur sont dans `core` : il continue donc de tourner même quand toutes les fenêtres de l’app Mac sont fermées.
- L’app Mac ne garde aucun état et ne prend aucune décision : elle affiche l’état du cœur et lui renvoie les clics.
- `plugin` ne détient aucune clé et ne répond jamais à votre place ; quand le cœur ne répond pas, Claude Code vous pose la question comme d’habitude.
- Pour ce qui circule entre les apps, le serveur n’a aucun code de déchiffrement : il est incapable de déchiffrer par construction, pas seulement par principe. Les conversations avec un clone sur le web sont à part : elles se trouvent dans `services/account/src/web` et utilisent les clés propres au serveur.

## Compiler depuis les sources

Toutes les parties d’OpenPeas se compilent sur un Mac ; l’app iOS et l’app Mac ne se compilent que sous macOS.

| Outil | Version |
|---|---|
| Node | 26 (voir `.node-version`) |
| pnpm | 12 (`npm install -g pnpm@12`) |
| Rust | indiquée dans `rust-toolchain.toml` (installez d’abord [rustup](https://rustup.rs)) |
| Xcode | 27, avec le simulateur iOS |
| XcodeGen | récent (`brew install xcodegen`), génère le projet Xcode de l’app Mac |
| CocoaPods | 1.17, installé avec Bundler |
| PostgreSQL et Mosquitto | 16 et version actuelle, pour les tests du serveur |
| Claude Code | version actuelle |

```sh
npm install -g pnpm@12 && pnpm install   # phone app, plugin, shared packages
pnpm check                          # format, lint, type check
cargo test                          # Rust crates
```

- **App mobile :** `cd apps/mobile && bundle install && cd ios && bundle exec pod install`, puis lancez-la depuis Xcode.
- **App Mac :** lancez `xcodegen` dans `apps/desktop/mac`, puis ouvrez `CouchShip.xcodeproj` ; `sh apps/desktop/mac/scripts/test-all.sh` lance tous les tests côté Mac. Le cœur et le plugin se compilent et se testent avec `cargo` et `node` seulement ; seule l’app Mac a besoin de Xcode.
- **Serveur :** `cd services/account && npm ci && sh scripts/selfcheck.sh` lance tous les tests du serveur.

La compilation native est gourmande : 16 Go de mémoire ou plus, c’est nettement plus confortable. Pour tester sur un vrai appareil, ou utiliser les notifications et « Se connecter avec Apple », il vous faut votre propre compte développeur Apple ; tout le reste tourne dans le simulateur.


## Feuille de route

La première version prend en charge l’iPhone et le Mac ; un client Windows est la prochaine étape prévue.

**Dans la première version :** l’app iPhone (qui fonctionne aussi sur iPad), l’app Mac, le plugin Claude Code, le relais et le service de comptes, les contacts et les tâches confiées, le clone et la discussion sur le web, l’auto-hébergement avec sa console d’administration, et six langues (anglais, chinois simplifié, japonais, coréen, français, espagnol).

| Statut | Quoi |
|---|---|
| Prévu | Client Windows. Le cœur en Rust est écrit pour compiler sous Windows ; l’app Windows viendra après celle du Mac. |
| Prévu | Des relances, comme « me le rappeler plus tard », des vérifications de recette, et un bilan en fin de journée |
| Pas décidé | Client Linux, HarmonyOS, Apple Watch |
| Pas prévu | D’autres agents de code que Claude Code |

Vos idées sont les bienvenues dans les [Discussions](https://github.com/OpenPeas/openpeas/discussions/categories/ideas).

## FAQ

<details>
<summary><strong>OpenPeas a-t-il besoin de mes identifiants Claude ou de ma clé d’API ?</strong></summary>

Non. OpenPeas ne lit, ne stocke et ne transmet jamais vos identifiants Claude ni votre clé d’API. Claude Code continue de tourner sur votre ordinateur avec votre propre compte, et OpenPeas s’y connecte uniquement par des interfaces documentées par Anthropic, comme les plugins et les hooks. Votre compte OpenPeas est distinct de votre compte Claude. [Plus de détails sur la page Sécurité](https://openpeas.com/fr/security).
</details>

<details>
<summary><strong>OpenPeas ralentit-il mon Mac ?</strong></summary>

Non. Avec 23 fenêtres Claude Code ouvertes et seulement l’icône dans la barre des menus, l’interface d’OpenPeas utilise environ 0 % de CPU et 22 Mo de mémoire, et son service en arrière-plan environ 2,6 % de CPU et 46 Mo ; avec la fenêtre principale ouverte, l’interface monte à environ 78 Mo. Dans chaque fenêtre Claude Code, le plugin ajoute environ 0,05 % à 0,1 % de CPU. Vérifiez par vous-même dans le Moniteur d’activité, en cherchant `couchship`.
</details>

<details>
<summary><strong>Les suggestions du jour d’OpenPeas s’améliorent-elles avec le temps ?</strong></summary>

Oui. Les suggestions du jour d’OpenPeas apprennent de ce que vous en faites. Votre Mac garde 30 jours de vos choix (**Lancer**, **C’est fait**, **Plus tard**, **Ignorer**, **Arrêter**), de la raison choisie et de ce que vous avez écrit dans **Dire à Claude**, et les transmet à Claude la fois suivante, avec une règle pour chaque cas : ce qui est fait ou mis de côté pour plus tard ne revient pas comme nouvelle suggestion, ce qui reste sans réponse 3 jours de suite descend dans la liste, et **Pas juste** pousse Claude à chercher où il s’est trompé. Claude tient aussi jusqu’à 10 lignes de **Vos habitudes**, que vous pouvez supprimer dans les réglages. **D’où viennent ces suggestions** indique combien de vos retours ont servi cette fois-ci. [Comment il apprend de vos retours](https://openpeas.com/learn/make-claude-code-learn-from-feedback) (en anglais).
</details>

<details>
<summary><strong>OpenPeas peut-il voir mon code ?</strong></summary>

Non. OpenPeas chiffre le code, les commandes et les conversations sur vos appareils, et le serveur OpenPeas n’a pas les clés pour les ouvrir. Il y a deux exceptions : quelques lignes courtes dans la Dynamic Island et sur l’écran verrouillé de l’iPhone (nom de la tâche, ce que vous devez décider, début de la commande), que vous pouvez désactiver dans l’app ; et la saisie vocale, dont l’enregistrement passe par notre serveur jusqu’à Soniox, un service de reconnaissance vocale, pour être transformé en texte. Les conversations avec un clone sur le web sont un cas à part : notre serveur peut les lire. [Ce que stocke le serveur](#ce-que-le-serveur-voit-et-ne-voit-pas).
</details>

<details>
<summary><strong>Quelle différence entre OpenPeas et le Remote Control officiel ?</strong></summary>

Le Remote Control de Claude Code vous permet de poursuivre une session Claude Code depuis votre téléphone ou un navigateur. OpenPeas gère tout un groupe de fenêtres à la fois : tout ce qui demande votre décision est dans une seule liste, vous voyez où en est chaque tâche, et chaque jour il vous suggère quoi faire ensuite. Il y a en plus un clone qui accueille les gens à votre place, et des tâches à confier à vos contacts. Remote Control est fait par Anthropic et ne demande aucune app supplémentaire. [Comparatif complet](#comparé-aux-autres-solutions).
</details>

<details>
<summary><strong>Utiliser Claude Code depuis mon téléphone consomme-t-il plus ?</strong></summary>

Non. Suivre l’avancement et toucher des boutons dans OpenPeas ne consomme rien. Un message envoyé à une fenêtre depuis votre téléphone compte exactement comme si vous le tapiez sur l’ordinateur. Quelques fonctions consomment un peu de votre forfait : les suggestions du jour (activées par défaut, désactivables), la transformation en cartes à boutons des questions qu’une fenêtre pose en texte libre, et, quand vous vous en servez, les tâches confiées et les réponses préparées par le clone. À part la transcription de la saisie vocale, OpenPeas lui-même n’appelle aucun modèle d’IA.
</details>

<details>
<summary><strong>Mon ordinateur doit-il rester allumé pour utiliser Claude Code depuis mon téléphone ?</strong></summary>

Oui. Claude Code tourne sur votre ordinateur : s’il se met en veille, est refermé ou s’éteint, Claude Code s’arrête aussi. OpenPeas vous indique sur le téléphone quand l’ordinateur est hors ligne. Les réponses que vous donnez entre-temps lui sont transmises à son retour, et celles qui ont expiré ne sont jamais exécutées. Pendant qu’une tâche tourne, OpenPeas garde le Mac éveillé, tant que vous ne le refermez pas. Pour discuter avec vos contacts, l’ordinateur n’a pas besoin d’être allumé.
</details>

<details>
<summary><strong>OpenPeas fonctionne-t-il avec l’app de bureau Claude Code, ou seulement en ligne de commande ?</strong></summary>

Avec les deux. Le plugin OpenPeas se charge dans chaque fenêtre Claude Code de votre Mac, qu’elle tourne dans l’app de bureau Claude ou dans un terminal. Il faut Claude Code 2.1.317 ou version ultérieure. Les fenêtres ouvertes avant l’installation d’OpenPeas doivent être rouvertes une fois.
</details>

<details>
<summary><strong>Si je perds mon téléphone, quelqu’un peut-il contrôler mon ordinateur ?</strong></summary>

Depuis un autre téléphone ou depuis votre Mac, retirez le téléphone perdu de votre compte OpenPeas : il ne pourra plus jamais joindre votre ordinateur. Ses clés sont verrouillées dans le stockage sécurisé du téléphone, et un appareil retiré est déconnecté sur-le-champ.
</details>

<details>
<summary><strong>Pour une tâche lancée depuis le téléphone, comment sont gérées les autorisations ?</strong></summary>

Exactement comme dans Claude Code. Les modes d’OpenPeas sont les modes officiels Auto, Manual, Accept edits, Plan et Bypass permissions. Par défaut, c’est celui que vous avez choisi la dernière fois, et vous pouvez en changer à tout moment après le lancement. OpenPeas ne refuse aucune commande de lui-même et n’ajoute aucune limite ; ce qui doit vous être demandé arrive sur votre téléphone. [Modes d’autorisation](#modes-dautorisation).
</details>

<details>
<summary><strong>OpenPeas est-il open source ? Sous quelle licence ?</strong></summary>

Oui, OpenPeas est entièrement open source. L’app mobile, l’app Mac, le plugin et le serveur sont tous dans ce dépôt. Le serveur, relais de notifications compris, est sous licence AGPL-3.0 ; les apps et le plugin sont sous licence Apache-2.0.
</details>

<details>
<summary><strong>OpenPeas est-il payant ?</strong></summary>

Non, il est gratuit, et le code est open source.
</details>

Plus de questions : [la FAQ du site](https://openpeas.com/fr/faq).

## Contribuer

Les signalements de bugs et les idées sont les bienvenus. Nous n’acceptons pas de pull requests de code : [CONTRIBUTING.md](CONTRIBUTING.md) (en anglais) explique pourquoi, et comment vous pouvez aider autrement. Pour les questions, rendez-vous dans les [Discussions](https://github.com/OpenPeas/openpeas/discussions). Merci de respecter notre [code de conduite](CODE_OF_CONDUCT.md) (en anglais).

## Licence, remerciements et avertissement

**Licence.** Serveur et relais de notifications : [AGPL-3.0](services/LICENSE). App mobile, app Mac et plugin : [Apache-2.0](LICENSE).

**Remerciements.** OpenPeas repose sur des projets open source, dont React Native, Tokio, Serde, les crates RustCrypto, rusqlite et SQLite, rumqttc, rustls, Fastify, PostgreSQL, Eclipse Mosquitto, noble-curves et Sparkle. La liste complète, avec la licence de chacun, se trouve dans [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

**Avertissement.** OpenPeas est un produit indépendant. Il n’est ni conçu, ni approuvé, ni sponsorisé par Anthropic. Claude et Claude Code sont des marques d’Anthropic. Apple et le logo Apple sont des marques d’Apple Inc., déposées aux États-Unis et dans d’autres pays. App Store est une marque de service d’Apple Inc.

<sub>Dernière mise à jour de ce README : 17 décembre 2026.</sub>
