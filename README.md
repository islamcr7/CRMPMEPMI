# CRM PME / PMI

CRM web pour petites et moyennes entreprises : contacts & entreprises, pipeline commercial, activités, devis & factures, multi-utilisateurs avec rôles.

**Stack** : React 19 + Vite + Tailwind CSS 4 + TanStack Query (client) · Node.js + Express 5 + Prisma 6 + Zod (API) · PostgreSQL 16 (Docker).

## Démarrage rapide

Prérequis : Node.js 20+ et Docker Desktop.

```bash
npm install                 # installe client + serveur (workspaces npm)
cp server/.env.example server/.env   # puis changez JWT_SECRET
npm run db:up               # lance PostgreSQL (port 5433)
npm run db:migrate          # crée les tables
npm run db:seed             # données de démonstration + comptes
npm run dev                 # API :4000 + interface http://localhost:5173
```

Comptes de démonstration (mots de passe dans `server/.env`) :

| Rôle | Email |
| --- | --- |
| Administrateur | `admin@crm.local` |
| Commercial | `commercial@crm.local` |

## Fonctionnalités

- **Tableau de bord** : pipeline en cours et pondéré, gagné du mois, taux de transformation, factures à encaisser / en retard, tâches du jour, affaires gagnées sur 6 mois.
- **Entreprises & contacts** : fiches complètes, recherche, filtres (statut, « mes fiches »), pagination, vue 360° (contacts, opportunités, activités, documents).
- **Pipeline** : Kanban par glisser-déposer (Nouveau → Qualifié → Proposition → Négociation → Gagné / Perdu), probabilité automatique selon l'étape, montants par colonne.
- **Activités** : appels, rendez-vous, emails, tâches, notes ; échéances, assignation, vues « en retard / aujourd'hui / 7 jours / terminées ».
- **Devis & factures** : lignes HT / TVA multi-taux / TTC, devise et TVA par défaut paramétrables, téléchargement en PDF, impression, transformation devis → facture (le devis passe « accepté » et l'opportunité « gagnée »).
  - Numérotation séquentielle par année : `DEV-2026-0001`, `FAC-2026-0001`.
  - Les factures brouillon ont un numéro provisoire ; le numéro définitif est attribué à l'émission (pas de trou dans la séquence).
  - Un document émis n'est plus modifiable ; il peut seulement être annulé.
- **Acomptes** : facture d'acompte en pourcentage d'un devis, répartie par taux de TVA ; la facture de solde déduit les acomptes émis.
- **Devis en ligne** : un lien client permet de consulter le devis, télécharger le PDF, l'accepter ou le refuser sans compte. Le nom, la date et le commentaire sont enregistrés, et le responsable est prévenu. C'est un accord tracé, pas une signature électronique qualifiée.
- **Factures récurrentes** : mensuelles, trimestrielles, semestrielles ou annuelles ; brouillon à vérifier, émission automatique, ou émission et envoi par email.
- **Automatisations** (Administration) : relance d'impayé par tâche ou par email, devis sans réponse, tâche créée à une étape du pipeline, opportunité dormante. Vérifiées toutes les 10 minutes, une seule action par fiche, sans rattrapage des retards antérieurs à l'activation. Les emails partent entre 8 h et 20 h, heure du serveur (variable `TZ`).
- **Agenda** : vues mois et semaine, déplacement à la souris, échéances des factures, devis et opportunités ; adresse d'abonnement pour Google Agenda ou Outlook (lecture seule) et fichier .ics par activité.
- **Notifications** : devis accepté ou refusé, tâche ou opportunité confiée, facture récurrente créée, automatisation en échec.
- **Doublons** : détection par nom, email, téléphone, identifiant fiscal ou site web, puis fusion (définitive) vers la fiche conservée.
- **Mon compte** : changement de mot de passe, double authentification par application (avec 10 codes de secours), fermeture des autres sessions. En cas d'oubli : lien par email si SMTP est configuré, sinon lien de 24 h créé par un administrateur.
- **Paiements** : encaissements partiels ou totaux (virement, chèque, espèces, carte, prélèvement), reste à payer, passage automatique en « payée » au solde ; supprimer un paiement fait repasser la facture en « émise ».
- **Avoirs** : une facture émise ne s'annule plus directement ; « Créer un avoir » émet un avoir `AV-2026-0001` du même montant et annule la facture.
- **Recouvrement** : factures non soldées, balance âgée (non échu, 1–30, 31–60, 61–90, + de 90 jours), relance en un clic. La relance est tracée dans l'historique du client, le compteur de relances augmente, et votre messagerie s'ouvre avec un email prérempli : rappel puis « Relance n°2… ».
- **Envoi par email** : devis, factures et relances partent du CRM avec le PDF joint, après relecture du message. L'envoi est tracé dans l'historique du client ; un devis brouillon envoyé passe « envoyé ». Sans serveur SMTP, les relances s'ouvrent dans votre messagerie. Voir [Envoi d'emails](#envoi-demails-smtp).
- **Rapports** : chiffre d'affaires facturé HT (avoirs déduits) et opportunités gagnées, par mois, commercial, client et produit ; prévisions à 6 mois pondérées ; export CSV.
  - Le commercial est le responsable de l'opportunité, sinon de l'entreprise, sinon l'auteur de la facture.
  - **Objectifs mensuels** par commercial, mesurés sur les opportunités gagnées ; chacun voit le sien sur le tableau de bord.
- **Champs personnalisés** (Administration) : texte, nombre, date, liste ou oui/non sur les entreprises, contacts et opportunités. Ils figurent dans les fiches, les formulaires et les exports CSV (pas dans l'import).
- **Pièces jointes** sur les fiches et les documents : 5 Mo par fichier, 50 par fiche, enregistrées dans la base de données. Les droits sont ceux de la fiche.
- **Historique et journal d'audit** : qui a créé, modifié, supprimé, envoyé ou encaissé quoi, avec les valeurs avant / après et la mention « via l'assistant ». Onglet « Historique » sur chaque fiche, journal complet dans Administration.
- **Catalogue produits & services** : prix HT, TVA, unité, référence ; ajout d'une ligne de devis ou de facture en un clic depuis l'éditeur.
- **Import / export CSV** : import de contacts, entreprises et produits, avec correspondance automatique des colonnes, aperçu et rapport d'erreurs par ligne.
  - Formats acceptés : exports Excel FR (Windows-1252, séparateur `;`), Google Sheets et autres CRM.
  - Les doublons sont ignorés : contacts par email, entreprises par nom, produits par nom ou référence. Les entreprises inconnues sont créées automatiquement.
  - Export de toutes les listes (contacts, entreprises, opportunités, factures et avoirs, produits) : fichier CSV qui s'ouvre directement dans Excel.
- **Rôles & droits** (Administration → Rôles & droits) : rôles personnalisables.
  - Chaque rôle a une grille de droits par module : voir, créer, modifier, supprimer, plus des droits spécifiques (encaisser et relancer, émettre des avoirs, import, export, administration).
  - Chaque rôle a aussi une **visibilité** : toutes les fiches, ou seulement celles dont l'utilisateur est responsable. Les devis et factures de ses clients restent visibles.
  - Cinq rôles sont livrés : Administrateur, Manager, Commercial (ses fiches), Comptable, Lecture seule.
  - Le serveur contrôle chaque action ; l'interface masque ce qui n'est pas autorisé. Un changement de droits s'applique immédiatement.
  - Garde-fous : le rôle Administrateur ne peut être ni supprimé ni privé de la gestion des utilisateurs et des rôles, et il reste toujours au moins un administrateur actif. Personne ne peut accorder un droit qu'il n'a pas, ni gérer un compte plus puissant que le sien.
- **Assistant IA** (bouton ✨ en bas à droite, ou `Ctrl+J`) : répond aux questions sur vos données, propose des actions, rédige des emails et des relances, analyse le pipeline et donne des conseils. Détails dans la section [Assistant IA](#assistant-ia).
- **Paramètres** : identité de l'entreprise (en-tête des documents), devise (EUR, DZD, MAD, TND, XOF…), TVA par défaut, délai de paiement, RIB, pied de page.

## Structure

```
client/            Interface React (Vite)
  src/pages/       Écrans (Dashboard, Companies, Pipeline, Documents…)
  src/components/  UI réutilisable, formulaires, sélecteurs
  src/lib/         Client API, authentification, formatage, libellés
server/            API Express
  prisma/          Schéma, migrations, données de démo
  src/routes/      Une route par module (auth, companies, contacts, deals, activities, documents…)
  src/middleware/  Authentification JWT (cookie httpOnly) et rôles
scripts/           Tests de l'API
.claude/agents/    Agent Claude Code qui teste la sécurité et la logique du backend
```

## Commandes utiles

| Commande | Rôle |
| --- | --- |
| `npm run dev` | API + interface en mode développement |
| `npm run deploy:local` | Compile puis lance la **version de production** en local sur http://localhost:8080 : un seul serveur, interface compilée, mode production (base Docker requise). Arrêtez d'abord `npm run dev` sous Windows |
| `npm run serve:local` | Relance la version de production déjà compilée, sans recompiler (port modifiable : `PORT_LOCAL`) |
| `npm run typecheck` | Vérification TypeScript client + serveur |
| `npm run test:smoke` | 96 vérifications de bout en bout de l'API (serveur lancé, base seedée). **Crée des données** : à lancer de préférence sur une base de test (voir ci-dessous) |
| `npm run test:features` | 101 vérifications de sécurité, de facturation (y compris en parallèle) et d'automatisation. Termine par le test de la limite d'essais, qui **bloque la connexion 15 minutes** depuis cette adresse (ou jusqu'au redémarrage de l'API) |
| `npm run db:studio -w server` | Explorer la base (Prisma Studio) |
| `npm run db:reset` | **Efface toute la base** puis la recrée et la re-seede (développement uniquement) |

### Tests sur une base séparée

Le test de fumée crée des factures, des paiements et des avoirs, qu'on ne peut pas supprimer. Pour garder la base de démo propre, lancez-le sur la base `crm_test` (déjà créée dans le conteneur) :

```bash
cd server
DATABASE_URL="postgresql://crm:crm@localhost:5433/crm_test?schema=public" npx prisma migrate deploy
DATABASE_URL="postgresql://crm:crm@localhost:5433/crm_test?schema=public" API_PORT=4100 npx tsx src/index.ts
# dans un autre terminal :
bash scripts/smoke-test.sh http://localhost:4100/api
node scripts/feature-test.mjs http://localhost:4100/api
```

Le premier script utilise des noms fixes : relancez-le sur une base neuve. Avec la variable `AUTOMATIONS=off`, l'API ne lance pas les automatisations planifiées.

### Agent de test de sécurité

[`.claude/agents/testeur-securite.md`](.claude/agents/testeur-securite.md) décrit un agent pour Claude Code. Il attaque une copie locale de l'API sur une base jetable (droits, portée, sessions, entrées, facturation en parallèle), puis rend un rapport avec preuves, sans modifier le code. Pour l'utiliser, demandez à Claude Code : « lance l'agent testeur-securite ».

## Assistant IA

L'assistant fonctionne avec tout fournisseur compatible avec l'API OpenAI (`/chat/completions` avec outils) : OpenAI, Mistral, Groq, OpenRouter, DeepSeek, Azure OpenAI, ou un modèle local via Ollama ou LM Studio. Le modèle doit gérer l'appel d'outils (*tool calling*).

Renseignez trois variables dans `server/.env` (ou dans le tableau de bord Render pour la démo), puis redémarrez l'API :

```
AI_API_KEY="votre-clé"
AI_BASE_URL="https://api.openai.com/v1"   # adresse du fournisseur, jusqu'à /v1
AI_MODEL="nom-du-modèle"
```

Variables facultatives : `AI_MAX_STEPS` (appels d'outils par question, 8 par défaut) et `AI_TIMEOUT_MS` (60000 par défaut). Sans configuration, le panneau affiche « Assistant non configuré ».

Fonctionnement :
- L'assistant consulte le CRM **avec les droits de l'utilisateur connecté** : il ne voit que ce que l'utilisateur voit (portée « ses fiches » comprise).
- Il peut créer une tâche ou un rendez-vous, mettre à jour une opportunité ou créer un contact, mais **chaque action doit être confirmée** dans le panneau. Rien n'est écrit sans un clic sur « Confirmer ».
- Le droit **Assistant IA → Utiliser l'assistant** (Rôles & droits) contrôle l'accès ; il est activé pour les cinq rôles livrés.
- Les questions et les données consultées sont envoyées au fournisseur choisi : vérifiez ses conditions avant d'utiliser des données réelles.
- Limite : 40 requêtes par utilisateur toutes les 10 minutes.

## Envoi d'emails (SMTP)

Renseignez les variables dans `server/.env` (ou dans le tableau de bord Render), puis redémarrez l'API :

```
SMTP_HOST="smtp.votre-fournisseur.com"
SMTP_PORT="587"
SMTP_USER="identifiant"
SMTP_PASS="mot-de-passe"
SMTP_FROM="factures@votre-domaine.com"
```

- Vérifiez ensuite avec **Paramètres → Envoi d'emails → M'envoyer un email de test**.
- Avec Gmail ou Microsoft 365, il faut en général un mot de passe d'application, pas le mot de passe du compte.
- La connexion est toujours chiffrée dès qu'un identifiant est renseigné. Le mot de passe n'est jamais enregistré dans la base.
- Les réponses des clients arrivent à l'adresse de l'utilisateur qui a envoyé l'email.
- **Render gratuit** bloque les ports 25, 465 et 587 : utilisez un fournisseur qui accepte le port 2525 (Brevo, Mailgun, SendGrid…).
- Limite : 60 emails par heure et par utilisateur.

## Démo en ligne gratuite (Render)

Le fichier [`render.yaml`](render.yaml) décrit tout le déploiement : une application web et une base PostgreSQL, toutes deux sur l'offre gratuite.

1. Poussez ce dépôt sur GitHub (un dépôt privé convient).
2. Sur [render.com](https://render.com), connectez-vous avec GitHub, puis **New → Blueprint** et choisissez ce dépôt.
3. Render demande `SEED_ADMIN_PASSWORD` et `SEED_SALES_PASSWORD` : choisissez les mots de passe des comptes de démo `admin@crm.local` et `commercial@crm.local`.
4. **Apply**. Le premier déploiement prend 5 à 10 minutes : installation, build, migrations, données de démo. L'adresse publique ressemble à `https://crm-pme-xxxx.onrender.com`.

Limites de l'offre gratuite :
- **Mise en veille** : l'application s'endort après 15 minutes sans visite. La première visite suivante prend environ une minute, le temps qu'elle redémarre. Ouvrez-la juste avant votre démo.
- **Base de données** : la base gratuite expire 30 jours après sa création. Render prévient par email ; il suffit de recréer la base depuis le Blueprint.

- **Automatisations** : elles s'arrêtent pendant la veille et reprennent à la visite suivante.

Chaque `git push` sur la branche suivie redéploie automatiquement l'application.

## Mise en production

1. Base PostgreSQL gérée, `DATABASE_URL` et un `JWT_SECRET` long et aléatoire, `NODE_ENV=production`.
2. `npm run build` puis `npm run db:deploy -w server`.
3. `npm start` : l'API sert aussi l'interface compilée (`client/dist`) sur `API_PORT`.
4. Placez-la derrière HTTPS (le cookie de session est `secure` en production). Renseignez `APP_URL` (adresse publique, utilisée dans les emails) et `TRUST_PROXY=1` si un proxy est devant l'API : sans lui, tous les visiteurs partagent la même limite d'essais. Sur Render, les deux sont détectés.
   Gardez une seule instance : les limites d'essais sont en mémoire. Changer `JWT_SECRET` déconnecte tout le monde, ferme les liens de devis et oblige à réactiver la double authentification.
5. Ne lancez pas le seed en production ; créez le premier administrateur via le seed avec vos propres valeurs `SEED_*`, puis changez son mot de passe.

## Pistes d'évolution

Avoirs partiels, synchronisation bidirectionnelle avec Google Agenda ou Outlook, import des champs personnalisés, multi-sociétés (multi-tenant), application mobile.
