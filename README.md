# Team Fr Compilator

Compilateur, gestionnaire et lanceur d'applications locales et projets **Replit** (HTML/JS statiques, builds Vite, ou sources React/TypeScript/TSX), conçu pour **Windows** et **Android**.

## Fonctionnalités principales

- **Écran d'accueil moderne** : thème sombre, icônes `lucide-react`, liste des applications installées (nom, photo de profil/icône, badge source, lancement rapide).
- **Ajout & Compilation Replit (`.zip` ou dossier)** :
  - Détection automatique de `index.html`, `dist/`/`build/`, `client/index.html`, `.replit`, `package.json`.
  - Compilation intégrée dans l'app via `esbuild-wasm` (TypeScript, TSX, JSX, CSS, Tailwind `@apply`/`@layer`, alias `@/`, `@shared/`, `~/`, suffixes `?raw`/`?url`).
  - Support des **Sites HTTPS** (encapsulation de projets Replit publiés dans une fenêtre dédiée).
- **Splash screen (1,5 s) & Ouverture intégrée** : vérification des métadonnées JSON et des fichiers avant d'ouvrir l'application directement dans la fenêtre, avec console de diagnostic intégrée.
- **Mise à jour instantanée (« Changer »)** : remplace les fichiers d'une application sans perdre son nom ni son icône.
- **Secrets & Proxy Backend `/api`** : détection automatique des variables `.env` / `import.meta.env` / `process.env` et reverse proxy local côté Windows pour conserver les API et la connexion.
- **Compilateur natif `.EXE` & `.APK`** : vérification des outils locaux (dernières versions), installation automatique des dépendances manquantes et génération d'exécutables portables `.exe` (ou `.apk` via Capacitor + Android SDK).
- **Updater local instantané** : met à jour le cœur applicatif de `Team Fr Compilator.exe` en ~4 secondes (`npm run update:local`) sans recompiler tout Electron.

## Scripts utiles

```bash
npm install
npm run dev              # Interface de développement
npm run build            # Compilation TypeScript + Vite
npm run update:local     # Met à jour le bundle local de l'app Windows sans recompiler le .exe
npm run electron:build   # Génère l'installeur Windows + test automatique anti-page-blanche
npm run test:anti-blank  # Lance le test Playwright anti-page-blanche sur le .exe final
```
