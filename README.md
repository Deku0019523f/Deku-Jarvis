# DEKU JARVIS

Assistant personnel IA pour **Windows**, pilotable depuis **Android** (PWA) sur le Wi-Fi local.

- **Serveur** Node.js (Express 5, Socket.IO, SQLite via sql.js, PowerShell) — modulaire, sans modèle IA local (léger pour 4 Go de RAM)
- **IA** Groq, Google Gemini, FreeModel : clés, modèle, test de connexion, principale + secondaire, basculement automatique, journal d'erreurs
- **Cerveau** à appels d'outils : « Jarvis, ouvre VS Code et lance mon projet Premium225 »
- **Dashboard** React + TypeScript + Vite + Tailwind : Accueil, Assistant, Contrôle PC, Applications, Fichiers, Automatisation, Mémoire, Paramètres
- **Bureau** Electron : zone de notification, démarrage automatique, installateur `.exe` (NSIS)

## Installation (utilisateur)
Voir [docs/INSTALLATION.md](docs/INSTALLATION.md) et [docs/ANDROID.md](docs/ANDROID.md).

## Développement
```bash
npm install            # installe aussi le frontend
npm run build:frontend
npm run server         # serveur seul → affiche l'adresse de la console PC
npm start              # application Electron
npm test               # 15 tests (unitaires + intégration avec faux serveurs IA)
npm run dist           # installateur Windows (à lancer sous Windows, ou via GitHub Actions)
```
Variables utiles : `JARVIS_DATA_DIR` (dossier de données), `JARVIS_ADMIN_TOKEN` (mode serveur seul).

## Sécurité (résumé)
- Aucune clé API dans le code : saisie dans Paramètres → IA, stockage chiffré (DPAPI Windows via Electron `safeStorage`, sinon AES-256-GCM avec clé locale) ; jamais renvoyée en clair.
- Écoute uniquement sur l'interface Wi-Fi/Ethernet privée détectée (+ boucle locale pour la console PC) ; contrôle du header `Host` (anti DNS-rebinding) ; HTTPS avec autorité de certification locale.
- Appairage : QR + code à usage unique (5 min) + code de vérification à 4 chiffres + validation sur le PC ; secret d'appareil haché ; sessions à jeton ; révocation immédiate ; permissions par appareil.
- L'IA n'a **pas** d'accès libre : elle n'appelle que les outils d'une liste blanche, validés par schéma, avec contrôle des permissions, des chemins (dossiers autorisés, liens symboliques résolus, zones système interdites) et journalisation. Les actions sensibles (fermer une app, supprimer, éteindre, lancer un programme avec arguments, enregistrer un script ou une automatisation…) exigent une confirmation explicite depuis le téléphone ou le PC.
- Terminal : uniquement des scripts PowerShell enregistrés et autorisés, paramètres passés en données (jamais concaténés). La commande libre est désactivée par défaut, activable uniquement depuis le PC, et reste soumise à confirmation.

## Limites connues — à valider sur un vrai Windows
Le développement et les tests ont eu lieu sur Linux : tout ce qui est propre à Windows (scripts PowerShell, agent de capture/saisie, liste des applications, alimentation, son, corbeille, démarrage automatique, installateur) est écrit avec soin mais **n'a pas pu être exécuté ici**. Faites un premier essai sur le PC cible et signalez toute anomalie.
- Le micro et l'installation PWA sur Android exigent HTTPS : installez le certificat local (voir docs/ANDROID.md).
- Le mot d'activation « Hey Jarvis » est une base expérimentale (reconnaissance du navigateur, page ouverte au premier plan).
- Les fenêtres de type UAC / écran sécurisé Windows ne sont pas visibles ni contrôlables à distance (limite de Windows).
- Le noyau de la fonction « tout contrôler » repose sur les outils fournis : Jarvis ne peut pas faire ce qu'aucun outil ne permet.
