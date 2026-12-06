# Les deux raccourcis du Garage

Apple n'autorise pas à installer un raccourci tout fait depuis un fichier : il
faut le créer une fois dans l'app **Raccourcis**. Comptez 15 minutes pour le
premier et 5 minutes pour le second. Tout se passe dans l'iPhone, sans Internet.

**Avant de commencer**, vérifiez qu'Apple Intelligence est activée dans
**Réglages → Apple Intelligence et Siri**.

## Vos données restent chez vous

- La lecture du texte (Texte en direct) et l'IA (**Utiliser le modèle →
  Sur l'appareil**) fonctionnent dans l'iPhone, même en mode avion.
- L'appli Garage n'a techniquement pas le droit d'envoyer quoi que ce soit sur
  Internet : la page l'interdit au navigateur.
- GitHub ne sert qu'à distribuer le programme. Il ne voit jamais vos données.
- Deux précautions de votre côté :
  1. Dans **Utiliser le modèle**, choisissez bien **Sur l'appareil**, et non
     « Private Cloud Compute » ni « ChatGPT ».
  2. Une capture d'écran que vous envoyez dans une conversation avec Claude,
     elle, part bien sur les serveurs d'Anthropic. Pour les tests, évitez d'y
     montrer vos vraies cartes grises ou factures.

**Astuce** : pour ajouter une action, touchez **Rechercher des actions** en bas
de l'écran et tapez le début de son nom. Les noms peuvent varier légèrement
selon la version d'iOS : prenez l'action la plus proche.

---

## Raccourci 1 : « Factures Garage »

Il lit vos factures (photos ou PDF) et prépare le fichier que l'appli importe.

### A. Créer le raccourci

1. Ouvrez **Raccourcis**, touchez **+** en haut à droite.
2. Touchez le nom en haut et renommez-le **Factures Garage**.
3. Touchez **ⓘ** (en bas) et activez **Afficher dans la feuille de partage**.
   Revenez en arrière.
4. Un bloc apparaît en haut : « Recevoir **Tout** depuis **Feuille de partage** ».
   - Touchez **Tout** et ne gardez cochés que **Images** et **PDF**.
   - Sur la ligne « S'il n'y a aucune entrée », choisissez **Continuer**.

### B. Choisir les factures

5. Ajoutez l'action **Si**.
   - Touchez « Condition » et choisissez **n'a aucune valeur**.
   - La variable doit être **Entrée du raccourci**. C'est généralement déjà le
     cas ; sinon, touchez-la pour la choisir.
6. Juste sous le **Si**, ajoutez **Sélectionner des photos**. Touchez la flèche
   **>** de l'action et activez **Sélectionner plusieurs**.
7. Sous l'action précédente, ajoutez **Définir la variable** et nommez la
   variable **Factures**. Sa valeur doit être **Photos**.
8. Sous **Sinon**, ajoutez **Définir la variable** **Factures**, avec la valeur
   **Entrée du raccourci**.

### C. Lire chaque facture

9. Après **Fin de si**, ajoutez **Répéter avec chaque élément**, et choisissez
   **Factures** comme liste. Toutes les actions suivantes, jusqu'à l'étape 15,
   vont **à l'intérieur** de ce bloc.
10. Ajoutez **Obtenir le texte de** (lecture du texte d'un PDF), appliqué à
    **Élément répété**.
11. Ajoutez **Extraire le texte de l'image** (Texte en direct), appliqué à
    **Élément répété**.
12. Ajoutez l'action **Texte** et mettez-y les deux résultats, l'un sous l'autre :
    - **Texte** (résultat de l'étape 10) ;
    - un retour à la ligne ;
    - **Texte extrait** (résultat de l'étape 11).
13. Ajoutez **Utiliser le modèle**.
    - Choisissez **Sur l'appareil**. C'est important : c'est ce qui garantit que
      rien ne part sur Internet.
    - Dans la demande, collez le texte ci-dessous, puis remplacez `[TEXTE]` par la
      variable **Texte** de l'étape 12 :

```
Tu lis le texte d'un document concernant une voiture ancienne : facture de garage ou de pièces, carte grise (certificat d'immatriculation), procès-verbal de contrôle technique ou attestation d'assurance. Réponds uniquement avec un objet JSON, sans aucun autre texte, avec ces clés (null si absent) : "type_document" (un seul mot parmi : facture, controle_technique, carte_grise, assurance, autre), "date" (AAAA-MM-JJ, date du document), "garage" (nom de l'entreprise), "montant_ttc" (nombre), "kilometrage" (nombre), "immatriculation" (champ A sur la carte grise), "vin" (numéro de châssis ou de série, champ E sur la carte grise), "numero_moteur", "marque" (champ D.1), "modele" (champ D.3), "annee" (année de première mise en circulation), "date_premiere_immatriculation" (champ B, AAAA-MM-JJ), "prochain_ct" (date limite du prochain contrôle technique, AAAA-MM-JJ), "echeance_assurance" (AAAA-MM-JJ), "collection" (true si véhicule de collection), "type" (un mot parmi : entretien, reparation, restauration, controle_technique, achat, autre), "titre" (résumé en moins de 8 mots), "pieces" (liste des pièces et travaux). Document : [TEXTE]
```

14. Ajoutez **Encoder en base64**, appliqué à **Élément répété**. Touchez la
    flèche **>** et choisissez « Sauts de ligne : **Aucun** ».
15. Ajoutez l'action **Dictionnaire** avec 4 éléments, tous de type **Texte** :

| Clé | Valeur |
|---|---|
| `nom` | **Élément répété**. Touchez la variable une fois insérée et choisissez **Nom**. |
| `texte` | **Texte** (étape 12) |
| `extraction` | **Réponse** (étape 13) |
| `data` | **Texte encodé en base64** (étape 14) |

16. Ajoutez **Ajouter à la variable**, avec la valeur **Dictionnaire**, dans une
    variable nommée **Lot**.

### D. Enregistrer le fichier pour l'appli

17. Après **Fin de la répétition**, ajoutez **Combiner le texte**.
    - Choisissez **Lot**.
    - Comme séparateur, prenez **Personnalisé** et tapez une virgule `,`.
18. Ajoutez **Texte** et écrivez : `[`, puis la variable **Texte combiné**,
    puis `]`, sans espace.
19. Ajoutez **Définir le nom**, appliqué à ce **Texte**, avec le nom
    `factures-garage.json`.
20. Ajoutez **Enregistrer le fichier**.
    - Touchez la flèche **>** et désactivez « Demander où enregistrer ».
    - Choisissez un dossier, par exemple **Sur mon iPhone → Garage** (créez-le
      dans l'app Fichiers si besoin).
    - Activez **Remplacer**.
21. Facultatif : ajoutez **Afficher la notification** avec le texte « Factures
    prêtes : ouvrez Garage → Importer ».

### E. Utiliser le raccourci

- **Photos déjà prises** : lancez « Factures Garage » depuis l'app Raccourcis
  (ou demandez à Siri), puis sélectionnez les factures.
- **Pièce jointe de mail** : ouvrez la pièce jointe, touchez **Partager**, puis
  **Factures Garage**.
- **Ensuite**, dans l'appli Garage : **Importer des factures → Choisir le fichier
  du raccourci → factures-garage.json**. Vérifiez chaque facture, puis
  **Valider**.

Traitez de préférence **10 à 20 photos à la fois** : la lecture par l'IA prend
quelques secondes par facture.

---

## Raccourci 2 : « Rappels Garage »

Il ajoute vos échéances (CT, assurance, vidange…) dans l'app **Rappels**, qui
vous prévient même quand l'appli Garage est fermée.

1. Dans **Raccourcis**, touchez **+** et nommez-le **Rappels Garage**.
2. Touchez **ⓘ** et activez **Afficher dans la feuille de partage**.
3. Dans le bloc « Recevoir… » :
   - ne gardez que **Texte** ;
   - pour « S'il n'y a aucune entrée », choisissez **Obtenir le presse-papiers**.
4. Ajoutez **Obtenir le dictionnaire de**, appliqué à **Entrée du raccourci**.
5. Ajoutez **Obtenir la valeur du dictionnaire** : « Obtenir **Valeur** pour la
   clé `rappels` dans **Dictionnaire** ».
6. Ajoutez **Répéter avec chaque élément**, appliqué à **Valeur du
   dictionnaire**. Dans ce bloc :
   1. **Obtenir la valeur du dictionnaire**, clé `titre`, dans **Élément
      répété**.
   2. **Obtenir la valeur du dictionnaire**, clé `date`, dans **Élément
      répété**.
   3. **Ajouter un rappel** :
      - titre : la valeur `titre` ;
      - liste : **Garage** (créez cette liste dans l'app Rappels si besoin) ;
      - touchez **>**, activez **Me rappeler** → **À une heure**, et choisissez
        la valeur `date`.
7. Après **Fin de la répétition**, ajoutez **Afficher la notification** :
   « Rappels du Garage ajoutés ».

**Utilisation** : dans l'appli Garage, touchez **Rappels → Envoyer à l'app
Rappels**, puis choisissez **Rappels Garage** dans le menu. Seules les
nouvelles échéances sont envoyées, sans doublons.

---

## Raccourci 3 : « Chercher mes documents » (fouille de la photothèque)

Il parcourt vos photos, lit chacune dans l'iPhone et garde seulement celles qui
ressemblent à une facture, une carte grise, un PV de contrôle technique ou une
attestation d'assurance. L'appli regroupe ensuite ces documents par voiture et
vous **propose de créer chaque voiture trouvée**.

1. Dans **Raccourcis**, touchez **+** et nommez-le **Chercher mes documents**.
2. Ajoutez **Rechercher des photos**, puis touchez **Ajouter un filtre** :
   - **Date de création** **est dans les derniers** `2` **ans**. Commencez petit
     pour mesurer le temps, puis élargissez ;
   - ajoutez aussi **Type de support** **est** **Image**.

   Triez par **Date de création**, de la plus récente à la plus ancienne.
3. Ajoutez **Répéter avec chaque élément**, appliqué aux **Photos**. Dans ce bloc :
   1. **Extraire le texte de l'image**, appliqué à **Élément répété**.
   2. **Faire correspondre** (Correspondance au texte). Motif :
      ```
      (?i)(facture|total ttc|net à payer|certificat d.immatriculation|carte grise|contr[ôo]le technique|proc[èe]s.verbal|attestation d.assurance|carte verte)
      ```
      Dans : **Texte extrait**.
   3. **Si** **Correspondances** **a une valeur**. Dans le Si :
      - **Redimensionner l'image** : **Élément répété**, largeur `1600`, hauteur
        **automatique** ;
      - **Convertir l'image** en **JPEG**, avec une qualité d'environ 70 % ;
      - **Utiliser le modèle** (**Sur l'appareil**), avec le même texte qu'à
        l'étape 13 du raccourci 1, en mettant **Texte extrait** à la place de
        `[TEXTE]` ;
      - **Encoder en base64** l'**Image convertie** (Sauts de ligne :
        **Aucun**) ;
      - **Dictionnaire** avec les clés `nom` (**Élément répété → Nom**),
        `texte` (**Texte extrait**), `extraction` (**Réponse**) et `data`
        (**Texte encodé en base64**) ;
      - **Ajouter à la variable** **Lot**.
   4. Laissez le **Sinon** vide.
4. **Les Fichiers aussi.** Après **Fin de la répétition** :
   1. Ajoutez **Obtenir le contenu du dossier**. Touchez « Dossier » et
      choisissez où sont vos documents : par exemple **Sur mon iPhone**,
      **Téléchargements** ou **iCloud Drive**. Touchez la flèche **>** et
      activez **Récursif**, pour inclure les sous-dossiers.
   2. Ajoutez **Filtrer les fichiers** : choisissez **Toute** (au lieu de
      « Toutes »), puis ajoutez ces conditions : **Extension du fichier** **est**
      `pdf` / `jpg` / `jpeg` / `png` / `heic`, une condition par extension.
   3. Ajoutez **Répéter avec chaque élément** sur ces **Fichiers**. Dedans :
      - **Obtenir le texte de** **Élément répété** (lit les PDF) ;
      - **Extraire le texte de l'image**, appliqué à **Élément répété**
        (photos et PDF scannés) ;
      - **Texte**, avec les deux résultats l'un sous l'autre ;
      - **Faire correspondre**, avec le même motif qu'à l'étape 3, dans ce
        **Texte** ;
      - **Si** **Correspondances** **a une valeur** : **Utiliser le modèle**
        (**Sur l'appareil**, même message, avec ce **Texte**), **Encoder en
        base64** l'**Élément répété** (Sauts de ligne : **Aucun**), puis
        **Dictionnaire** (`nom`, `texte`, `extraction`, `data`) et **Ajouter à
        la variable** **Lot**.
5. Après la dernière **Fin de la répétition**, faites comme les étapes 17 à
   21 du raccourci 1, avec le nom de fichier `documents-garage.json`.

**Utilisation**

1. Lancez le raccourci **branché sur le secteur**. Comptez environ une seconde
   par photo pour la lecture, et quelques secondes de plus par document trouvé
   pour l'IA.
2. Dans l'appli Garage, ouvrez **Importer des documents**, choisissez
   `documents-garage.json`, puis :
   - la liste **Véhicules trouvés dans vos documents** s'affiche, les plus
     documentés en haut ;
   - **cochez uniquement vos voitures**, laissez cochée la case « Écarter
     les documents des véhicules non cochés » (locations, annonces, voitures
     d'amis…), puis touchez **Créer les voitures cochées** ;
   - validez ensuite les documents un par un.

Vous pouvez relancer la recherche plus tard, par exemple sur une autre
période : les documents déjà importés sont reconnus et ignorés.

**Si c'est trop long** : retirez l'action **Utiliser le modèle** de ce
raccourci et mettez un texte vide pour `extraction`. L'appli lira les documents
elle-même, un peu moins finement.

---

## Si quelque chose bloque

- **« Utiliser le modèle » est introuvable** : Apple Intelligence n'est pas
  activée, ou l'iPhone n'est pas à jour. Vous pouvez sauter l'étape 13 et mettre
  un texte vide pour `extraction` : l'appli lira quand même la facture, un peu
  moins finement.
- **L'appli indique « Lue automatiquement (à vérifier) » au lieu de « Lue par
  Apple Intelligence »** : la réponse du modèle n'était pas exploitable pour
  cette facture. Vérifiez les champs avant de valider.
- **Une étape ne ressemble pas à ce qui est décrit** : envoyez une capture
  d'écran à Claude.
