# SubTrack

Une page pour voir ce que coûtent ses abonnements, et ce qu'on économiserait en en coupant.

## Lancer

Ouvrir `index.html` dans un navigateur. Il n'y a rien à installer.

Les données restent dans le navigateur (`localStorage`). Elles ne sont pas partagées entre appareils, et vider les données du site les efface.

## Importer un relevé

1. Exporter le relevé au format CSV depuis le site de sa banque, si possible sur trois mois ou plus.
2. Cliquer sur « Importer un relevé », choisir le compte et le fichier.
3. Vérifier les abonnements proposés, puis valider.

Le fichier est lu dans le navigateur et n'est envoyé nulle part. Seuls les abonnements validés sont enregistrés, pas les autres transactions. Si les colonnes sont mal devinées, « Régler les colonnes » permet de les corriger ; le réglage est retenu pour ce compte.

Le dossier `exemples` contient trois faux relevés pour essayer. Ne jamais mettre de vrai relevé dans ce dépôt.

## Fichiers

- `logic.js` : les calculs (dates, totaux, prélèvements), sans lien avec la page
- `app.js` : l'affichage, le formulaire et la sauvegarde
- `import.js` : la lecture du CSV et la détection des abonnements, sans lien avec la page
- `import-view.js` : l'écran d'import
- `guide.html` : où trouver le fichier à importer, banque par banque
- `tests.html` : à ouvrir dans un navigateur pour lancer les tests des calculs et de l'import

## Choix de la V1

- Éteindre un abonnement est une simulation : cela ne le résilie pas.
- Le total mensuel est une moyenne : un abonnement annuel compte pour un douzième.
- Tous les montants sont en euros.
