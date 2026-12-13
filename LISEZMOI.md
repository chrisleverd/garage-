# Garage pour iPhone

Une application pour l'historique de vos voitures anciennes, qui fonctionne
**entièrement sur l'iPhone**, même sans réseau.

## Version 5 (06/12/2026)

- Le **numéro de version** s'affiche en bas de l'accueil et dans Sauvegarde.
- Quand une nouvelle version est publiée, un bandeau **« Nouvelle version de
  Garage prête »** apparaît. Touchez **Installer**, c'est tout.

## Nouveautés précédentes

- **Import et lecture automatique des factures**, photos et PDF de mail, grâce
  au raccourci « Factures Garage » (voir `GUIDE-RACCOURCIS.md`). La lecture se
  fait dans l'iPhone, avec Texte en direct et Apple Intelligence sur l'appareil.
  L'appli remplit la date, le garage, le montant, le kilométrage et les pièces,
  et devine la voiture (immatriculation ou modèle). Vous validez.
- **Reconnaissance des infos du véhicule** sur tous les documents : numéro de
  châssis (VIN ou ancien numéro de série), numéro moteur, immatriculation,
  marque, modèle, année, première mise en circulation, mention « collection »,
  date du prochain CT, échéance d'assurance. Sur une **carte grise**, la voiture
  se crée toute seule. Ailleurs, l'appli propose de compléter la fiche et
  signale un numéro différent de celui enregistré.
- **Fouille des Photos et des Fichiers** avec le raccourci « Chercher mes
  documents ». L'appli liste les véhicules trouvés, **vous cochez les vôtres**,
  et les documents des autres sont écartés. Les doublons sont ignorés.
- Valider un **contrôle technique** recalcule tout seul la date du prochain
  (5 ans en carte grise collection, 2 ans sinon).
- **Rappels** : les échéances sont envoyées dans l'app Rappels de l'iPhone avec
  le raccourci « Rappels Garage ». Vous êtes prévenu même appli fermée.
- **iPhone Duo déplié** (et iPad) : mise en page sur deux colonnes.

### Mettre à jour une appli déjà installée

1. Dans votre dépôt GitHub, touchez **Add file → Upload files**.
2. Renvoyez tous les fichiers de ce zip, puis touchez **Commit changes**.
3. Ouvrez l'appli Garage. Si un bandeau « Nouvelle version prête » apparaît,
   touchez **Installer**. Vérifiez ensuite le numéro de version en bas de
   l'accueil. Lors du passage de la version 2 à la 5, le bandeau n'existe pas
   encore : fermez et rouvrez simplement l'appli une ou deux fois.

Vos données ne bougent pas.

- Les données (fiches, interventions, factures, photos) restent **uniquement
  dans le téléphone**.
- L'appli est verrouillée : le navigateur lui interdit tout envoi vers Internet.
- La sauvegarde se fait par un fichier que vous rangez où vous voulez.

## Pourquoi faut-il la mettre en ligne une fois ?

Sur iPhone, une appli web doit être téléchargée une première fois depuis une
adresse sécurisée (https). On publie donc **le programme**, jamais vos données,
sur un hébergement gratuit. Ensuite, l'appli est gardée dans le téléphone et
s'ouvre même en mode avion.

N'importe qui pourrait ouvrir cette adresse, mais il verrait une appli vide :
vos données ne sont jamais sur le serveur.

## Installation depuis l'iPhone, avec GitHub Pages (gratuit, 10 minutes)

1. Dans l'app **Fichiers**, touchez `garage-iphone.zip` pour le décompresser.
2. Dans Safari, créez un compte sur **github.com**.
3. Créez un nouveau dépôt (bouton **+ → New repository**) :
   - nom : `garage` ;
   - cochez **Public** ;
   - validez avec **Create repository**.
4. Dans le dépôt, touchez **uploading an existing file**. Sélectionnez
   **tous les fichiers** du dossier décompressé (Sélectionner → Tout
   sélectionner), y compris ceux du module de lecture (`tesseract…`,
   `fra.traineddata.gz`, `pdf…`, `…wasm`).

   Puis touchez **Commit changes**.
5. Allez dans **Settings → Pages**. Sous « Branch », choisissez **main**, puis
   **Save**. Une à deux minutes plus tard, l'adresse apparaît, du type
   `https://votre-nom.github.io/garage/`.
6. Ouvrez cette adresse dans **Safari**, touchez **Partager → Sur l'écran
   d'accueil**, puis ouvrez l'appli **depuis l'écran d'accueil**.

L'appli est installée. À partir de là, ouvrez-la toujours depuis son icône.

## Sauvegarder (important)

Les données ne sont que dans le téléphone. Un bouton en haut à droite indique
ce qui n'est pas encore sauvegardé, et l'appli prévient au bout de 30 jours
sans sauvegarde.

1. Ouvrez **Sauvegarde et restauration → Créer une sauvegarde**.
2. Choisissez où ranger le fichier :
   - **Enregistrer dans Fichiers → Sur mon iPhone** : le fichier reste dans le
     téléphone, et protège si l'appli est supprimée ;
   - **AirDrop** vers un ordinateur ;
   - une **clé USB** branchée à l'iPhone : protège aussi si le téléphone est
     perdu.

Pour restaurer : **Sauvegarde et restauration → Choisir un fichier**. La
sauvegarde est fusionnée avec ce qui existe, sans rien effacer ni créer de
doublons.

## À savoir

- Ne supprimez pas l'appli de l'écran d'accueil sans avoir fait une sauvegarde :
  iOS effacerait ses données.
- Pour les photos de factures : **+ Intervention → Facture ou photo → Prendre
  une photo**. Elles sont réduites automatiquement.
- Le **dossier d'historique** de chaque voiture s'imprime ou s'enregistre en
  PDF, pour une vente ou une expertise.

## Pour plus tard (PC, assistant)

Chaque fiche porte un identifiant unique et sa date de modification. La
synchronisation avec le PC et le branchement sur l'assistant pourront donc
s'ajouter sans rien ressaisir : le fichier de sauvegarde servira de passerelle.

## Nouveautés de la version 7
- Carnet d'entretien adapté à chaque modèle (2CV/Méhari, Porsche 911 air, Combi VW), personnalisable.
- Hivernage et remise en route, avec check-lists.
- Plafond de kilomètres de l'assurance, avec alerte à 80 %.
- Mode contrôle routier : carte grise, assurance et CT en un écran.
- Galerie photos, pièces et références, carnet d'adresses.
- Dépenses par année et par voiture, coût au km, comparaison avec la valeur agréée.
- Dossier de vente avec photos et copies des justificatifs.
- Export des échéances vers le Calendrier de l'iPhone (.ics, alerte à 9 h).
- Bouton « Annuler » pendant 10 s après chaque suppression.
- Mode tablette : liste des voitures à gauche quand l'iPhone est déplié.
- Bouton « Sauvegarder maintenant » sur l'accueil.
- Import : factures de plusieurs pages, détection des doublons, garages retenus (une facture d'un garage connu va directement sur la bonne voiture).
- Facultatif : Apple Intelligence dans le raccourci pour une lecture plus fine. Tout reste sur l'iPhone.

## Nouveautés de la version 8
- Chaque ligne de la facture est lue : désignation, quantité, montant.
- La rubrique « Travaux effectués » devient le titre et le détail de l'intervention.
- Les pièces sont cochées d'office (pas la main-d'œuvre ni les frais) et rangées dans « Pièces » de la voiture.
- Le carnet d'entretien reconnaît l'huile moteur et le filtre à huile comme une vidange.
- Montant TTC correct même quand il est sous son libellé (factures en tableau).

## Nouveautés de la version 9
- Si aucun texte n'a été lu sur une photo, l'appli le signale et propose de coller le texte (Texte en direct de l'iPhone).
- « Relire ce document » sur un document déjà enregistré : il est relu et remplace l'ancienne intervention.
- Les documents en attente sont relus automatiquement après une mise à jour de l'appli.
- « Relire les documents déjà importés » dans l'écran Importer.

## Version 10
- Plaque lue à côté de « Immatriculation », même avec un chiffre en trop tapé par le garage (CP9229-QP), et rapprochée de la plaque de la fiche (CP-229-QP).

## Version 11
- Import du dossier Garage-Scan : chaque photo + son fichier texte du même nom. Tout est rempli automatiquement.

## Version 13
- Photo de chaque voiture : sur l'accueil et en haut de sa fiche. Touchez la zone en haut de la fiche pour l'ajouter ou la changer.

## Version 14
- Les mises à jour s'installent toutes seules à l'ouverture de l'appli. Le bandeau, s'il apparaît pendant une saisie, est centré et cliquable.

## Version 15
- **Lecture automatique du texte dans l'appli**, sans Internet ni raccourci : choisissez une photo ou un PDF de facture
  (Importer, + Intervention ou + Document), l'appli lit le texte toute seule et remplit la date, le garage, le montant TTC,
  le kilométrage, le titre, les travaux, les lignes de la facture et les pièces à ranger. Vous vérifiez, puis vous validez.
  - Photos : Tesseract.js et le français, intégrés à l'appli. Une photo prise de travers est retournée automatiquement.
  - PDF reçus par mail : texte du PDF lu directement. PDF scannés : chaque page est lue comme une photo.
- **Documents liés à chaque voiture** (+ Document sur la fiche) : anciennes factures, historique, ancien propriétaire,
  expertise, FFVE, revue technique… Plusieurs fichiers à la fois. La catégorie, la date et le titre sont proposés
  d'après le texte. Les anciennes factures peuvent aussi rejoindre la chronologie, avec leurs pièces.
- **Recherche dans le texte des documents** depuis l'accueil (un garage, une pièce, un ancien propriétaire…).
  « Importer → Rendre cherchables les documents déjà enregistrés » lit ceux enregistrés avant cette version.
- Le texte lu est visible sur chaque document. Bouton « Lire le texte automatiquement » sur un document en attente.
- Sécurité : l'appli peut lire ses propres fichiers (`connect-src 'self'`), et toujours rien sur Internet.
  `'wasm-unsafe-eval'` permet au module de lecture de fonctionner ; il n'ouvre aucun accès au réseau.
- Le module de lecture (environ 14 Mo) est gardé dans l'iPhone dès la première ouverture avec réseau, puis il marche en mode avion.
  Il n'est pas retéléchargé aux prochaines mises à jour de l'appli.
- Logiciels libres inclus : Tesseract.js 7 et pdf.js 5 (licence Apache 2.0, voir les fichiers LICENCE).

## Version 16
- Les **PDF s'affichent** dans l'appli : dans le dossier de vente (toutes les pages, à l'écran et à l'impression),
  dans l'aperçu d'un document et dans les documents à valider. Avant, l'iPhone ne montrait qu'une case « PDF ».

## Version 17
- **« À surveiller » se modifie** (bouton « Modifier » sur l'accueil, lien sur chaque voiture) :
  - toucher une alerte ouvre ce qu'elle concerne (fiche de la voiture, carnet d'entretien, hivernage, sauvegarde) ;
  - chaque alerte peut être repoussée d'une semaine ou d'un mois, ou masquée ; elle revient d'elle-même si sa date change ;
  - vous choisissez ce que l'appli surveille et quand prévenir (jours avant le CT ou l'assurance, % du plafond de km, délai de sauvegarde) ;
  - **vos propres éléments** par voiture : batterie, pneus, petite fuite, cotisation au club… avec une date ou un kilométrage,
    une répétition (« tous les … mois ») et un bouton « C'est fait » qui reporte la date et l'inscrit dans la chronologie.
    Sans date, l'élément reste affiché comme pense-bête. Les éléments datés partent aussi dans Rappels et le Calendrier.
- Les réglages et vos éléments sont inclus dans la sauvegarde.

## Version 18
Sur chaque voiture, de nouveaux raccourcis :
- **⛽ Carnet de bord** : pleins (litres, prix, compteur) avec la consommation réelle aux 100 km, le prix moyen du litre
  et le coût du carburant ; sorties et rallyes (distance, météo, remarques sur la voiture).
- **🔧 Mémo technique** : pression des pneus, huile et quantité, références des filtres, bougies, allumage, batterie,
  carburant… Partageable, et rappelé dans le contrôle routier et la check-list.
- **✅ Avant de partir** : check-list à cocher (niveaux, pneus, éclairage, papiers, trousse), modifiable.
- **🛒 À acheter** : liste des pièces à commander, budget estimé ; « Acheté » la range dans « Pièces ».
- **📝 Bon pour le garage** : fiche prête pour le garagiste (travaux à faire, éléments surveillés, pièces à poser,
  mémo, derniers travaux), à imprimer ou partager.
- **🏷️ Annonce de vente** : texte rédigé d'après la fiche, les travaux et les factures, à copier dans votre annonce.
Et aussi :
- **Mon année** sur l'accueil : km parcourus, sorties, travaux, carburant, assurance, coût total et coût au km.
- **Âge de la voiture**, anniversaire de mise en circulation, rappel du passage possible en carte grise de collection.
- Nouveaux champs : mise en circulation, couleur, puissance fiscale, prime d'assurance annuelle.
- **Dépenses** : répartition par type de travaux, carburant par voiture, **export pour Numbers ou Excel** (CSV).
- Les montants affichent les centimes (29,40 €). Le détail des interventions garde ses retours à la ligne.

## Version 19 (13/12/2026) — Garage intégré à l'assistant
- L'appli peut maintenant être ouverte **depuis l'assistant de la maison** (onglet Garage de l'assistant,
  adresse `…/garage/`). Ouverte de cette façon, elle **copie automatiquement vos données sur le PC**
  après chaque changement (fiches, interventions, pleins, factures et photos), et récupère celles saisies
  sur un autre iPhone. Le bouton en haut indique alors « ✓ Copié sur le PC ».
- Les échéances (contrôle technique, assurance, entretien, éléments à surveiller) et les dépenses
  (travaux, carburant) apparaissent dans l'assistant : Aujourd'hui, Ma semaine, Budget, Bilan, Recherche.
- Ouverte depuis GitHub Pages comme avant, l'appli fonctionne exactement comme la version 18 (rien n'est envoyé).
- Pour passer de l'ancienne adresse à l'assistant : dans l'ancienne appli, **Sauvegarde → Créer une sauvegarde** ;
  dans l'appli ouverte depuis l'assistant, **Sauvegarde → Choisir un fichier**. Tout est repris, puis copié sur le PC.
