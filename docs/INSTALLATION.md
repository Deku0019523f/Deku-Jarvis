# Installation sur le PC Windows

## Avec l'installateur
1. Récupérez `DEKU JARVIS Setup x.y.z.exe` (onglet *Actions* du dépôt GitHub → artefact `deku-jarvis-installer`, ou section *Releases*).
2. Lancez-le (Windows peut afficher « éditeur inconnu » : l'installateur n'est pas signé ; *Informations complémentaires → Exécuter quand même*).
3. DEKU JARVIS démarre, une icône apparaît près de l'horloge. Fermer la fenêtre le laisse tourner en arrière-plan ; *Quitter* se trouve dans le menu de l'icône.
4. **Paramètres → IA** : collez une clé Groq (console.groq.com), Gemini (aistudio.google.com) ou FreeModel, choisissez le modèle, testez la connexion.
5. **Paramètres → Général** : activez « Lancer au démarrage de Windows » si souhaité.

Le pare-feu Windows peut demander d'autoriser DEKU JARVIS sur les **réseaux privés** : acceptez (sinon le téléphone ne pourra pas se connecter).

## Générer l'installateur soi-même
Sur Windows : `npm install` puis `npm run dist` → `release/*.exe`.
Ou poussez le projet sur GitHub et lancez le workflow *Build Windows installer*.

## Données
`%APPDATA%\DEKU JARVIS\data` : base SQLite, certificats, journal. Désinstaller ne les supprime pas.
