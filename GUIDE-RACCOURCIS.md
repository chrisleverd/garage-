# Les deux raccourcis du Garage

Apple n'autorise pas à installer un raccourci tout fait depuis un fichier : il
faut le créer une fois dans l'app **Raccourcis**. Comptez 15 minutes pour le
premier et 5 minutes pour le second. Tout se passe dans l'iPhone, sans Internet.

**Avant de commencer**, vérifiez qu'Apple Intelligence est activée dans
**Réglages → Apple Intelligence et Siri**.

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
Tu lis le texte d'une facture de garage, de pièces ou de contrôle technique pour une voiture ancienne. Réponds uniquement avec un objet JSON, sans aucun autre texte, avec ces clés : "date" (format AAAA-MM-JJ), "garage" (nom de l'entreprise), "montant_ttc" (nombre, total à payer), "kilometrage" (nombre ou null), "immatriculation" (ou null), "vehicule" (marque et modèle s'ils sont indiqués, ou null), "type" (un seul mot parmi : entretien, reparation, restauration, controle_technique, achat, autre), "titre" (résumé en moins de 8 mots), "pieces" (liste des pièces et travaux). Facture : [TEXTE]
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
