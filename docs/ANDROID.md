# Connecter un téléphone Android

Le téléphone et le PC doivent être sur **le même Wi-Fi**.

1. Sur le PC : **Paramètres → Appareils & sécurité → Appairer un téléphone** (ou *Accueil → Appairer un téléphone*).
2. Scannez le QR code avec l'appareil photo du téléphone. Une page **Connexion sécurisée** s'ouvre.
3. **Étape 1 (une fois)** : téléchargez le certificat, puis *Paramètres Android → Sécurité → Chiffrement et identifiants → Installer un certificat → Certificat d'autorité de certification*. Cela permet HTTPS sans avertissement, indispensable pour le **micro** et l'**installation de l'app**. (Le nom exact des menus varie selon la marque.)
4. **Étape 2** : ouvrez le lien d'appairage. Le téléphone affiche un code à 4 chiffres ; vérifiez qu'il est identique à celui affiché sur le PC, puis cochez les permissions et **Autorisez** sur le PC.
5. Dans Chrome : menu ⋮ → **Installer l'application** pour l'avoir sur l'écran d'accueil.

Révoquer un téléphone : *Paramètres → Appareils & sécurité → Révoquer*.

## Dépannage
- *« Aucun réseau local détecté »* : connectez le PC au Wi-Fi puis redémarrez DEKU JARVIS.
- Page injoignable : pare-feu Windows (autoriser les réseaux privés), ou « isolation des clients » activée sur la box/le routeur.
- Micro refusé : vous êtes en HTTP ou le certificat n'est pas installé.
- Changement d'adresse IP du PC : régénérez le certificat (*Paramètres → Réseau*) puis redémarrez.
