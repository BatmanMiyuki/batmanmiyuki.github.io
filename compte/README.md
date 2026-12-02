# 🏦 Compte — mon argent, clair et net

Application de suivi d'argent **personnelle**, **installable** (PWA) et **100 % hors ligne**.
100 % HTML / CSS / JavaScript : aucun framework, aucun serveur, aucune donnée envoyée nulle part.

> Le solde démarre à **0,00 €**. Tu enregistres tes entrées et tes dépenses, l'app calcule tout le reste.

---

## 1. L'installer (3 façons)

| Ce que tu veux | Ce que tu fais |
|---|---|
| **Tester tout de suite** | ouvre `dist/Compte.html` (double-clic) → l'app fonctionne, données enregistrées dans ton navigateur |
| **Vraie app installable** | l'app est publiée sur **https://batmanmiyuki.github.io/compte/** — ouvre l'URL sur ton téléphone, puis « Installer l'application » |
| **Sur ton téléphone** | ouvre l'URL https sur mobile → menu du navigateur → **Ajouter à l'écran d'accueil** |

L'app installée a sa propre icône, démarre en plein écran, marche sans réseau, et a un raccourci
« Ajouter une dépense » (appui long sur l'icône).

**Reconstruire le paquet après une modification :**

```bash
./scripts/build.sh
```

→ génère `dist/compte-pwa.zip` (version à héberger) et `dist/Compte.html` (fichier unique autonome).

**Mettre à jour le site en ligne :**

```bash
git add -A && git commit -m "ma modification" && git push
```

GitHub Pages republie automatiquement en une minute environ. Après un changement de
fichiers en cache, incrémente `VERSION` dans `sw.js` (`compte-vN`) : les téléphones
installés téléchargeront la nouvelle version au lancement suivant.

### Déploiement (GitHub Pages)

- Le site est servi depuis la branche `main`, dossier racine (`/`).
- `.nojekyll` évite le traitement Jekyll : les fichiers sont servis tels quels.
- HTTPS est fourni par GitHub → condition nécessaire pour installer la PWA et
  enregistrer le service worker.

---

## 2. Ce que l'app fait

### Accueil
- **Solde total** de tous tes comptes, avec la variation de la période
- **Courbe de ton argent** (7 j / 30 j / 3 mois / 1 an / tout) — survol ou doigt pour la valeur exacte
- Entrées / dépenses / disponible par jour
- Dernières opérations et répartition « où part mon argent »
- Bouton **œil** : masque tous les montants d'un coup (métro, bureau, écran partagé)

### Opérations
- Ajout d'une **dépense** ou d'une **entrée** : montant (clavier numérique, boutons +1 → +100), **libellé** (facultatif — c'est lui qui sert de catégorie), date, compte
- **Feuille d'ajout rapide** (bouton + ou touche `N`) accessible depuis n'importe quel écran
- **Virement entre comptes** (ne compte ni en entrée ni en dépense)
- Historique groupé par jour avec le net du jour, recherche et filtres

### Analyse
- **Donut** de répartition des dépenses
- **Barres** entrées vs dépenses sur 6 mois
- **Budgets par libellé** : plafond mensuel, barre de progression, alerte orange à 80 %, rouge au dépassement

### Réglages
- Plusieurs **comptes** (courant / épargne / espèces) avec leur solde réel
- **Graphique unique** : la courbe du solde, plus une bande de barres sous la courbe avec les **entrées (vert) et dépenses (rouge)** de chaque jour / semaine / mois. Une opération reste donc visible même quand elle n'a aucun effet sur le solde (paire qui s'annule).
- **Robustesse des données** : un montant stocké en texte (`"120,50"`, `"1 234,56 €"`) ou une date au format `05/03/2026` sont convertis automatiquement — ils n'étaient avant ramenés à 0 € et disparaissaient des totaux et du graphique. Les opérations vraiment illisibles sont signalées dans Réglages avec un bouton **Réparer**.
- **Wrapped de fin d'année** (Réglages) : bilan de l'année en une image PNG 1080×1620 — entrées, dépenses, espèces vs carte, mois par mois, top 5 des libellés, plus gros poste. Compte à rebours en direct, bouton disponible jusqu'au **1er janvier 2027 à 20h00** (il disparaît ensuite tout seul), tout calculé en local.
- **Pas de catégories imposées** : le libellé de chaque opération *est* la catégorie, et les libellés déjà utilisés sont proposés en un tap
- **Mode privé**, **thème clair / sombre / automatique**
- **Sauvegarde JSON** (export / import), **réinitialisation**
- **Code d'accès à 4 chiffres** (haché en SHA-256, jamais stocké en clair)
- **Installation** et information de stockage

---

## 3. Architecture

```
banque/
├── index.html              structure de l'app (vues, feuille modale, gabarits)
├── manifest.webmanifest    identité PWA : icônes, couleurs, raccourcis
├── sw.js                   service worker : cache du shell → hors ligne
├── assets/
│   ├── app.css             design system (tokens, clair/sombre, responsive)
│   └── app.js              état, calculs, rendu, graphiques SVG, actions
├── icons/                  icônes 192/512, maskable, Apple touch
├── scripts/build.sh        fabrique dist/ (zip PWA + fichier unique)
└── dist/                   paquets prêts à l'emploi
```

### Modèle de données (IndexedDB)

```
accounts      { id, name, kind: courant|epargne|cash, created_at }
meta          { key: 'app', ..., budgets: { "libellé": plafond } }
transactions  { id, type: in|out|transfer_in|transfer_out,
                amount, category_id, label, date, account_id, pair? }
meta          { key: 'app', onboarded, pin, theme, private, lastAccount }
```

**Le solde n'est jamais stocké.** Il est recalculé à chaque affichage à partir des
mouvements (`Σ entrées − Σ sorties`). C'est la règle d'or d'une comptabilité saine :
un solde enregistré finit toujours par diverger des écritures.

**Un virement = deux écritures** (`transfer_out` + `transfer_in`) liées par `pair`,
supprimées ensemble. Les statistiques les ignorent : déplacer son argent n'est pas
une dépense.

### Choix techniques

- **Aucune dépendance.** Pas de CDN, pas de police distante : l'app s'ouvre même sans
  réseau et affiche exactement la même chose partout.
- **Graphiques SVG faits main**, redessinés à la taille réelle du conteneur
  (`viewBox` calculé) : le texte n'est jamais étiré, du téléphone au grand écran.
- **Stockage à 3 niveaux** : IndexedDB → `localStorage` → mémoire. Si un navigateur
  refuse le stockage (iframe isolée, navigation privée), l'app reste utilisable et
  prévient que les données ne survivront pas à la fermeture.
- **Types normalisés à la lecture** (`normalizeKind`, `normalizeType`) : un import
  douteux ne peut pas casser les écrans.
- **Accessibilité** : contrastes vérifiés, `aria-label` sur les boutons-icônes,
  navigation clavier (`N` = nouvelle opération, `Échap` = fermer), `prefers-reduced-motion`.

---

## 4. Vie privée

- Aucune requête réseau après le chargement : pas de compte, pas d'analytics, pas de
  synchronisation. Le service worker ne fait même pas de `fetch` vers l'extérieur.
- Tout est dans le stockage du navigateur de **ton** appareil. Chrome/Safari peuvent
  effacer ces données si tu vides les données du site → **exporte régulièrement ta
  sauvegarde JSON** (Réglages → Exporter).
- Le code d'accès verrouille l'interface, pas le stockage : quelqu'un avec ta session
  ouverte n'est pas arrêté. C'est un confort, pas un coffre-fort.

⚠️ **Ce n'est pas une banque.** Aucun argent réel, aucune connexion bancaire, aucun
paiement. C'est un carnet de suivi.

---

## 5. Idées pour la suite

- Opérations récurrentes générées automatiquement (loyer, abonnements)
- Objectifs d'épargne avec progression
- Import CSV d'un vrai relevé bancaire
- Mode multi-devises
- Widget d'écran d'accueil (nécessite un développement natif)
