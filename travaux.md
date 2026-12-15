# KamerMap — Journal des travaux

**Date** : 7-10 décembre 2026
**Projet Supabase** : `auqdkvyrlryfffcncwha` (région AWS eu-west-1)
**Base source** : PostgreSQL locale `kamer` (PostGIS, port 5432)
**Fichier app** : `index.html` (SPA ~570 lignes)

---

## 1. Transfert PostgreSQL → Supabase (terminé)

### Connexion Supabase

- **REST API** : `https://auqdkvyrlryfffcncwha.supabase.co`
- **Clé anon** : `eyJhbGci...Pz6s` (dans index.html lignes 131-132)
- **Pooler session** : `postgresql://postgres.auqdkvyrlryfffcncwha:[PASSWORD]@aws-1-eu-west-1.pooler.supabase.com:5432/postgres`
- La connexion directe (`db.xxx.supabase.co`) résout uniquement en IPv6, inaccessible → pooler session mode utilisé.

### Process de transfert

1. **Création des tables** via `psql` sur le pooler (mêmes colonnes/types que source + index GIST sur `geom`)
2. **Export** : `\copy (SELECT ..., geom::text FROM table) TO 'fichier.csv' WITH (FORMAT csv, HEADER)` — WKB hex
3. **Import** : `\copy table FROM 'fichier.csv'` avec `statement_timeout = '300s'` — chunks 50k (5k pour polygones lourds)
4. **Vérification** : `SELECT count(*)` comparé source/destination

### Problèmes rencontrés

| Problème | Solution |
|---|---|
| `psql` non trouvé | Chemin complet : `/c/Program Files/PostgreSQL/17/bin/psql.exe` |
| Hostname direct IPv6 only | Passage par le pooler `aws-1-eu-west-1` |
| Statement timeout gros chunks | Réduction à 50k lignes + `SET statement_timeout = '300s'` |
| Polygones lourds (`natural_a`) | Chunks réduits à 5k |
| `landuse_a` / `roads_l_2026` existantes | Renommées `landuse_cameroun` / `road_cameroun` |

### Tables actives sur Supabase (32 tables — ~5M entités)

**Ponctuelles (_p) :**
| Table | Lignes | Description |
|---|---|---|
| `natural_p` | 542 670 | Éléments naturels (arbres, pics) |
| `utility_p` | 46 689 | Infrastructures utilitaires |
| `poi_p` | 41 454 | Points d'intérêt |
| `traffic_p` | 19 114 | Signalisation routière |
| `geoname_p` | 17 887 | Noms géographiques / localités |
| `water_p` | 3 949 | Points d'eau |
| `pow_p` | 3 054 | Lieux de culte |
| `address_p` | 1 486 | Adresses postales |
| `transport_p` | 438 | Transport (aéroports, gares) |
| `military_p` | 9 | Sites militaires |

**Linéaires (_l) :**
| Table | Lignes | Description |
|---|---|---|
| `road_cameroun` | 301 124 | Réseau routier |
| `misc_l` | 213 747 | Clôtures, murs, divers |
| `water_l_2026` | 27 801 | Cours d'eau |
| `railway_l` | 454 | Voies ferrées |
| `transport_l` | 209 | Lignes de transport |
| `utility_l` | 86 | Lignes utilitaires |
| `coastline_l` | 43 | Trait de côte |

**Surfaciques (_a) :**
| Table | Lignes | Description |
|---|---|---|
| `buildings_a_2026` | 3 492 216 | Bâtiments |
| `landuse_cameroun` | 256 544 | Occupation du sol |
| `natural_a` | 30 174 | Zones naturelles |
| `poi_a` | 11 179 | POI surfaciques |
| `water_a` | 3 797 | Plans d'eau |
| `pow_a` | 1 462 | Lieux de culte surfaciques |
| `traffic_a` | 774 | Zones de trafic |
| `transport_a` | 167 | Zones de transport |
| `utility_a` | 151 | Zones utilitaires |
| `landmass_a` | 38 | Masses terrestres |
| `military_a` | 6 | Zones militaires |
| `sea_a` | 3 | Zones maritimes |

**Administratives :**
| Table | Lignes |
|---|---|
| `regions` | 10 |
| `departements` | 58 |
| `arrondissements` | 360 |

**Tables supprimées** : `poi_p_2025`, `boundary_l`, `geoname_l`, `nonop_l`, `route_l`

---

## 2. Fonctions RPC Supabase (8 fonctions, toutes opérationnelles)

```sql
-- Toutes retournent TABLE(gid int, type text, name text, geom json) avec ST_AsGeoJSON
get_roads(bxmin, bymin, bxmax, bymax, zlevel)     -- routes filtrées par zoom
get_buildings(bxmin, bymin, bxmax, bymax)          -- bâtiments dans bbox
get_landuse(bxmin, bymin, bxmax, bymax)            -- occupation du sol
get_water_lines(bxmin, bymin, bxmax, bymax)        -- cours d'eau
get_water_areas(bxmin, bymin, bxmax, bymax)        -- plans d'eau
get_natural_areas(bxmin, bymin, bxmax, bymax)      -- zones naturelles
get_pois_bbox(bxmin, bymin, bxmax, bymax, tbl)     -- POIs par nom de table
get_misc(bxmin, bymin, bxmax, bymax)               -- lignes diverses (misc_l)
```

---

## 3. Application KamerMap — Architecture (v7, 11 déc 2026)

**Stack** : Vanilla JS + Leaflet.js (preferCanvas) + Supabase REST API
**Basemap** : 100% vectorielle depuis Supabase (pas de tuiles OSM/Carto externes)
**Styles** : Basés sur les fichiers QGIS `.qml` de `C:\Users\LENOVO\Desktop\projet_misael\Style_misael\`

### 3.1 Système de tuiles personnalisé

Le cœur de la performance est un **système de grille de tuiles** pour les couches polygonales et linéaires :

- **`csz(z)`** : retourne la taille de cellule selon le zoom (8° à z7, 0.0001° à z22)
- **`TL[key]`** : état par couche tuile — Map de `x/y → layer Leaflet`
- **`initTL(key)`** / **`refreshTL(key, loader, z)`** / **`removeTL(key)`** : cycle de vie
- Chaque cellule de la grille fait une requête RPC indépendante avec un buffer de 8%
- Les tuiles distantes (>2 cellules du viewport) sont purgées automatiquement
- Changement de zoom → vidage complet + rechargement

**Couches tuilées** (11) : `roads`, `buildings`, `landuse`, `natural`, `water_a`, `water_l`, `poi_a`, `transport_a`, `traffic_a`, `coastline`, `misc`

### 3.2 Couches ponctuelles et statiques

- **`ST[key]`** : état par couche point — `{layer, bounds, zoom, ctrl(AbortController)}`
- **`loadST`** : charge avec viewport élargi (buffer 80%), annule la requête précédente
- Rechargement si le viewport sort de la zone chargée ou si le zoom change (`zs:true`)

**Couches point** (14) : `geoname`, `poi_sante`, `poi_edu`, `poi_hotel`, `poi_admin`, `transport`, `poi_finance`, `poi_food`, `poi_shop`, `poi_loisir`, `poi_auto`, `pow`, `traffic`, `water_pt`

**Couches statiques** (4, chargées une fois) : `regions`, `depts`, `arronds`, `railway`

### 3.3 Throttling API

- Max **16 requêtes concurrentes** (`MAX_P=16`), les suivantes mises en file d'attente
- **Déduplication** via `rpcC` : même requête → même Promise (cache 6s)

### 3.4 Hiérarchie des routes (Panes Leaflet)

| Pane | z-index | Usage |
|---|---|---|
| `pLU` | 300 | Occupation du sol |
| `pNA` | 301 | Zones naturelles |
| `pPA` | 302 | POI surfaciques (terrains de sport, etc.) |
| `pTA` | 303 | Zones aéroportuaires |
| `pTfA` | 304 | Zones de parking |
| `pCL` | 309 | Trait de côte |
| `pWA` | 310 | Plans d'eau |
| `pWL` | 311 | Cours d'eau |
| `pRDc` | 320 | Routes — **casing** (bordure) |
| `pRDf` | 321 | Routes — **fill** (couleur) |
| `pRW` | 325 | Voies ferrées |
| `pMisc` | 335 | Clôtures / murs |
| `pBLD` | 340 | Bâtiments (avec `drop-shadow` CSS 3D) |
| `pA0`-`pA2` | 380-382 | Limites administratives |
| `pGeo` | 390 | Geonames (points) |
| `pGL` | 391 | Geonames (labels) |
| `pPOI` | 395 | Points d'intérêt |

Les routes sont triées par catégorie (`RD_O`) : track(0) < service(1) < residential(2) < tertiaire(3) < secondaire(4) < primaire(5) < trunk(6) < motorway(7).

### 3.5 Styles QGIS appliqués

**Source** : `C:\Users\LENOVO\Desktop\projet_misael\Style_misael\`

| Fichier QML | Application dans l'app |
|---|---|
| `road_l.qml` | Couleurs (motorway #bd0026, trunk #f0a096, primary #6a7f84, secondary #afb6bf, tertiary #ffffb2, residential #ffffff) + casings + largeurs **doublées** avec facteur zoom `f=max(0.4, min(2.5, (z-6)/7))` |
| `building_a.qml` | Fill #d8d2c5, outline #888888, effet 3D via CSS `drop-shadow` |
| `water_l.qml` | river #2dcdf1 w2.6, stream #1cbfe3 w1.3, canal #13b1d8 w0.8, drain #13b1d8 w0.3 |
| `water_a.qml` | pier/weir #2f4950, riverbank/water #13b1d8 |
| `landuse_a.qml` | 25 types : forest #a5cc96, residential #dbded7, commercial #f3d0d1, etc. |
| `natural_a.qml` | water #13b1d8, wood #a5cc96, scrub #c8d7ab, etc. |
| `poi_p.qml` | 94 types → emojis reconnaissables (🏫🏥💊🏨🏛️...) dans DivIcon cercle blanc |
| `pow_p.qml` | Lieux de culte : christian ⛪, muslim 🕌 |
| `transport_p.qml` | airport ✈️, railway_station 🚂, bus_station 🚌 |
| `traffic_p.qml` | fuel ⛽, parking 🅿️ |
| `geoname_p.qml` | Visibilité par type/zoom + styles de labels — extraits ligne par ligne (city: bold 16px uppercase #220b0b, county: 16px #4e4e4e, town: bold 16px #333, village: 14.5px #080517, hamlet: 15px #4e4e4e, suburb: 15px→14px, region: 17px uppercase #220b0b, state: 16px #820f5a, locality: 10px #3d0a3e / 9px bold #ee6408, farm: 14px #080517, place: 13px #080517, named_place: 9px #080517, chefferie: 12px bold #ff9e17) |

### 3.6 Visibilité des geonames par zoom (depuis QGIS scalemaxdenom — corrigé v6)

| Type | Zoom min | scalemaxdenom QGIS |
|---|---|---|
| city | 5 | 8 000 000 |
| state | 5 | 5 000 000 |
| region | 8 | 200 100 |
| town | 9 | 300 100 |
| county, village, hamlet, suburb, island, isolated_dwelling, locality, neighbourhood | 10 | 300 100 |
| named_place, place, chefferie | 13 | 100 100 / 50 100 |
| farm | 14 | 50 100 |

Les chefferies affichent un emoji 🏛️ au lieu d'un cercle + label orange bold.

### 3.7 Couches actives par défaut vs activables

**Par défaut (on:true)** : routes, landuse, natural, water_a, water_l, buildings, regions, arronds, geoname, poi_sante, poi_edu, poi_hotel, poi_admin, transport

**Activables (on:false)** : railway, depts, poi_finance, poi_food, poi_shop, poi_loisir, poi_auto, pow, traffic, water_pt, misc

### 3.8 Fonctionnalités UI

- **Panneau de couches** (gauche) : groupes dépliables avec toggle on/off par couche + légende par groupe
- **Barre de recherche** (centre top) : recherche temps réel sur geoname_p, poi_p, pow_p, address_p, arrondissements, départements, régions — navigation clavier (↑↓ Enter Esc)
- **Localisation GPS** (bouton droit top)
- **Zoom +/−** (bouton droit bas) — maxZoom 22 (~1:100)
- **Barre info** (centre bas) : coordonnées, niveau zoom, échelle
- **Popups** : clic sur tout objet → nom + type (emoji pour les POI)
- **Labels routes** : progressifs — motorway/trunk dès z14, primary z15, secondary z16, tertiary z17, résidentielle z18 — taille de police variable (13px→10px)
- **Écran de chargement** : logo KamerMap animé

### 3.9 Formule échelle

```
1:Math.round(559082264 * Math.cos(lat * Math.PI / 180) / Math.pow(2, zoom))
```

---

## 3bis. Version v8 (11 déc 2026) — rendu en tuiles et POI selon l'échelle

### Base Supabase
- **Sécurité** : `REVOKE EXECUTE` sur `insert_roads_batch` / `insert_landuse_batch` pour `anon` et `authenticated` (écriture publique possible auparavant). `search_path` figé sur les 8 fonctions `get_*`.
- **Colonnes `area_deg`** (générées, `ST_Area(geom)`) sur `landuse_cameroun`, `natural_a`, `water_a`, `poi_a`, `transport_a`, `traffic_a`.
- **`get_tile(layer, bxmin, bymin, bxmax, bymax, zlevel)`** : une seule fonction pour toutes les couches tuilées. Simplification `ST_Simplify` à 0,6 pixel, précision GeoJSON selon le zoom, polygones triés par surface décroissante avec filtre des polygones de moins de 2 px², routes et cours d'eau filtrés et triés par rang. Remplace les `LIMIT` sans tri qui créaient des trous (jusqu'à 179 521 bâtiments par cellule z13 pour une limite de 8 000).
- **Table `map_point_rules(tbl, type, minz, prio, cat)`** : zoom d'apparition et priorité de chaque type de point (environ 200 règles, `*` = règle par défaut d'une table). Pour modifier l'organisation des POI, il suffit de modifier cette table.
- **`get_points(bxmin, bymin, bxmax, bymax, zlevel, cats[])`** : une requête pour toutes les catégories de points, triée par priorité puis population. Elle normalise les types (`villaga`, `loality`, `scool`, majuscules, espaces) et détecte les chefferies par le nom.

### Application
- **Tuiles** : générations par zoom, l'ancienne reste affichée jusqu'au chargement de la nouvelle (plus de carte blanche). Chaque objet (gid) n'est dessiné qu'une fois, même s'il touche plusieurs cellules ; reprise par une tuile voisine si sa tuile est purgée. Requêtes annulées quand on change de zoom, cellules chargées du centre vers les bords.
- **Bâtiments** : dès z14 (seulement les grands, plus de 2,5 px²), cellules de 0,02° à z14, 0,01° à z15, 0,005° à z16.
- **Routes** : 3 panes de remplissage (mineures / moyennes / majeures) pour que l'ordre soit respecté entre tuiles.
- **Points** : placement glouton par priorité, sans chevauchement entre icônes et étiquettes, comme sur OSM. Une étiquette essaie plusieurs positions (droite, gauche, dessus, dessous pour les localités ; dessous, droite, gauche pour les POI). Le nom d'un POI s'affiche à partir de z17, ou 2 zooms après son apparition. Nouvelle catégorie « Divers ».
- **Noms de routes** : correction du plugin textpath (il écrivait dans le canevas avec `preferCanvas`), un seul SVG partagé.
- **Divers** : échappement HTML des noms (XSS), mention « © GEOSPATIAL SOLUTION — sources diverses, dont collectes de terrain », avec crédit OpenStreetMap (ODbL) pour les couches qui en proviennent (constante `ATTR_OSM`), échelle avec séparateur de milliers.

### v8.1 (12 déc 2026) — noms de rues et symboles
- **Noms de rues** : noir foncé (#111, demi-gras), sans halo. La taille de police vaut 80 % de la largeur de la chaussée, plafonnée à 13 px ; pas de nom en dessous de 8 px ni sur un tronçon plus court que le nom. Texte centré sur l'axe et lisible de gauche à droite. Au moins 220 px ou 2 longueurs de nom entre deux répétitions, nom centré sur le tronçon.
- **Largeur des routes** : facteur `rdF(z)` inchangé jusqu'à z15, puis ×1,4 par zoom (plafond 6), pour que les noms tiennent dans la rue.
- **Symboles** : taille selon le zoom (`poiSize` : 15 px à z14 jusqu'à 23 px à z19+, +2 px pour les priorités ≥ 70). Points de localités mis à l'échelle (`geoScale`). Pharmacie = croix verte SVG sans cercle ; police et gendarmerie = 👮.

### v8.2 (12 déc 2026) — édition des données par l'administrateur
- **Rues blanches** (residential, living_street, unclassified, road, pedestrian) : largeur −15 % (fill 3,4·f, casing 5,1·f).
- **Clics sur les couches empilées** : chaque pane a son propre canevas et seul le plus haut recevait les clics, si bien que les routes et les zones sous les bâtiments étaient inaccessibles. Les canevas laissent maintenant passer la souris et `canvasPick()` attribue le clic du pane le plus haut au plus bas.
- **Base** :
  - `kamermap_admins(email)` : comptes autorisés, à condition que l'e-mail soit confirmé dans Supabase Auth.
  - `kamermap_edit_log` : journal de chaque ajout, modification et suppression (qui, quand, ancienne et nouvelle valeur).
  - `km_save_feature(tbl, fid, ftype, fname, fgeom)` : ajout si `fid` est NULL, modification sinon. Fonction SECURITY DEFINER qui vérifie l'administrateur, contrôle le type de géométrie et répare les polygones invalides.
  - `km_delete_feature(tbl, fid)`, `km_get_feature` (géométrie complète, non simplifiée), `km_layer_types` (types d'une couche avec leur catégorie et leur effectif), `km_whoami`.
  - Liste blanche de 22 tables : toutes les couches affichées, plus `address_p`.
  - Séquences `gid` recalées sur le maximum (elles repartaient de 1 après l'import `\copy`). `gid` reçoit maintenant une valeur par défaut sur `road_cameroun` et `landuse_cameroun`.
- **Application** (bouton 👤 en haut à droite, Leaflet-Geoman 2.18.3) :
  - *Modifier* : cliquer un objet, puis changer son nom ou son type (liste classée par catégorie, ou « Autre type… »), modifier sa forme (sommets), le déplacer ou le supprimer (confirmation en deux temps). L'option « Afficher tous les points » désactive le masquage des POI pour pouvoir tous les sélectionner.
  - *Ajouter* : choisir la couche (points, lignes, surfaces, limites), le type et le nom, puis dessiner l'objet.
  - Après l'enregistrement, la couche se recharge sans écran blanc.
- **Pour créer un administrateur** : Supabase, Authentication, Users, Add user (cocher *Auto Confirm User*), puis exécuter :
  `insert into kamermap_admins(email) values ('adresse@exemple.cm');`
  Penser aussi à désactiver les inscriptions publiques (Authentication, Providers, Email, *Allow new users to sign up*).

### v8.3 (13 déc 2026) — nettoyage du schéma
- **Colonnes retirées** : `osm_id` (dans `water_l_2026`), `geomtype` (23 tables) et `aggtype` (13 tables). Leur contenu est archivé dans le schéma `km_archive`, non exposé à l'API, sous la forme d'une table `<table>_colonnes_retirees` (identifiant + colonnes) pour chacune des 24 tables concernées.
- **Renommage** : `lastchange` devient `lastupdate` dans les 23 tables ; `km_save_feature` met désormais `lastupdate` à la date du jour.
- La fonction d'import `insert_landuse_batch`, obsolète et déjà fermée au public, utilisait ces colonnes : elle ne fonctionne plus, et peut être supprimée.

### v8.4 (13 déc 2026) — vérification en deux étapes (OTP) et mot de passe oublié
- **Base** : `km_is_admin()` exige maintenant un compte listé, un e-mail confirmé **et** une session vérifiée par code (`aal2` dans le jeton). Le mot de passe seul ne permet plus aucune écriture. `km_whoami()` renvoie `listed`, `admin`, `aal` et `email`.
- **Connexion** : mot de passe, puis code à 6 chiffres d'une application d'authentification (TOTP : Google Authenticator, Microsoft Authenticator, Authy…). À la première connexion, l'activation est obligatoire : QR code ou clé à saisir, puis code de confirmation.
- **Mot de passe oublié** : lien « Mot de passe oublié ? », e-mail Supabase, retour sur KamerMap. Le code OTP est demandé avant de choisir le nouveau mot de passe, donc un accès à la boîte mail ne suffit pas. Un lien expiré est signalé et l'application propose d'en demander un nouveau.
- **Panneau admin, « Sécurité du compte »** : changer le mot de passe, ou changer d'authentificateur (nouveau téléphone).
- **Réglages Supabase** :
  - Authentication > URL Configuration : mettre l'adresse publique de KamerMap dans *Site URL* et *Redirect URLs*. Le lien de réinitialisation ne peut pas revenir vers un fichier ouvert en local (file://).
  - Authentication > Multi-Factor : TOTP activé (c'est le réglage par défaut).
- **Téléphone perdu** : supprimer le facteur dans `auth.mfa_factors` pour ce compte. Une nouvelle activation est alors proposée à la connexion suivante.

### v8.5 (13 déc 2026) — imagerie satellite sous le fond vectoriel
- Panneau des couches, nouveau groupe **Imagerie satellite** :
  - **Fond image** : Aucune, Google Satellite ou Sentinel-2 sans nuages (EOX, années 2016 et 2018 à 2025). Les fonds images sont dans le pane `pSat` (z 200), sous tout le fond vectoriel.
  - **Opacité des surfaces vectorielles** (curseur) : s'applique à l'occupation du sol, aux zones naturelles, aux équipements, au transport, au trafic et aux plans d'eau ; elle passe à 30 % quand un fond image est activé. Les routes, bâtiments, limites et points restent opaques.
- **Google** : Map Tiles API (2D Tiles, `mapType: satellite`). Jeton de session conservé environ 2 semaines dans le navigateur. Le copyright de la vue courante (endpoint `viewport`) s'affiche avec la mention « Google Maps ». La clé est la constante `GOOGLE_KEY` dans index.html.
- **Sentinel-2 à la demande** : fonction Supabase **`sentinel-image`** (Edge Function, Sentinel Hub Process API du CDSE). On lui envoie un polygone GeoJSON et une période ; elle renvoie un PNG découpé sur le polygone. Pixel par pixel, elle retient l'acquisition la plus récente sans nuage (masque SCL : ombres, nuages, cirrus) en mosaïque `ORBIT`. Rendus : couleurs naturelles, fausses couleurs, NDVI. Limites : 2 500 km², 120 jours, 1 500 px.
  - L'image se place dans le pane `pImg` (z 250), avec un réglage d'opacité et un téléchargement en PNG.
  - Accès réservé aux administrateurs connectés avec OTP, sauf si le secret `SH_PUBLIC=true` est défini.
  - Secrets à créer dans Supabase (Edge Functions > Secrets) : `SH_CLIENT_ID`, `SH_CLIENT_SECRET`.

### v8.6 (14 déc 2026) — attributs et fiche des routes
- **API Supabase** : « Max rows » passé de 1 000 à 15 000 (Settings > API), pour que les tuiles denses ne soient plus tronquées.
- **Nouvelles colonnes de `road_cameroun`** :
  - `etat` : bon, moyen, mauvais, très mauvais, impraticable, en travaux ;
  - `etat_date` : date du constat ;
  - `revetement` : bitume, béton, pavés, latérite, terre, gravier, sable ;
  - `largeur_m` ;
  - `description` (2 000 caractères au maximum) ;
  - `lastupdate`.
  Les listes de valeurs sont contrôlées par des contraintes CHECK.
- **`km_attr_fields`** : description des champs affichés et modifiables par couche (libellé, type, liste de valeurs, ordre). Les routes reprennent aussi les attributs existants : numéro (`ref`), sens (`oneway` B/F), vitesse maximale, pont, tunnel. Pour ajouter un champ à une autre couche : créer la colonne, puis une ligne dans cette table.
- **`km_feature_info(tbl, fid, with_geom)`** : fiche d'un objet (nom, type, champs avec leurs valeurs, longueur ou surface, date de mise à jour). Accessible en lecture publique.
- **`km_save_feature(…, fattrs jsonb)`** : enregistre aussi les attributs, seulement les champs décrits et modifiables. Les appels à 5 paramètres restent valides.
- **Web et mobile** : toucher une route ouvre sa fiche (état en couleur, revêtement, largeur, description, longueur). En mode Modifier ou Ajouter, la rubrique « Informations » du formulaire permet de saisir ces champs (listes, date, nombres, texte).

### v8.6.1 (14 déc 2026) — correctif : clic sur les routes
- **Cause** : Leaflet considère un polygone comme touché partout à l'intérieur, même sans remplissage. Les limites des régions et des arrondissements, affichées au-dessus des routes, captaient donc tous les clics : une popup « Centre » s'ouvrait au lieu de la fiche de la route.
- **Correctif** (`layerHit`) : un polygone sans remplissage ne réagit plus que sur son contour. La zone cliquable est élargie de 5 px autour des lignes (`L.Canvas` `tolerance: 5`), pour que les routes fines restent faciles à toucher.

## v8.7 — Catégories routières camerounaises, largeur, surbrillance (14/12/2026)

- **Colonne `classe`** (road_cameroun) : catégorie administrative du décret n° 2017/144 du 20 avril 2017 portant nomenclature routière — `autoroute`, `nationale`, `regionale`, `communale` (CHECK). Pré-remplie uniquement d'après le numéro de route (`ref`) : A… → autoroute (8), N…/RN… → nationale (2 467), P… (anciennes provinciales), D… (anciennes départementales) et R0xxx → régionale (2 560). Les 296 089 autres tronçons restent vides ; la fiche affiche alors la catégorie *estimée d'après le type*, en grisé. Champ éditable par l'administrateur (web et mobile).
- **Équivalences des types** : trunk → Route nationale ; primary → Route régionale principale ; secondary → Route régionale ; tertiary → Route communale principale ; unclassified → Route communale ; residential → Voirie urbaine (rue) ; track → Piste rurale. Légende mise à jour.
- **Fiche** : Catégorie, État, Revêtement et Largeur toujours affichés (« Non renseigné(e) » en grisé).
- **Surbrillance** : le tronçon cliqué est surligné en bleu (halo + axe) sur toute sa longueur, à partir de sa géométrie complète (`km_feature_info` avec `with_geom`). Elle disparaît à la fermeture de la fiche. Web : pane pEdit ; mobile : couche Polyline pendant que la fiche est ouverte.
- À noter : les préfixes X et F des numéros existants n'ont pas été classés (signification à confirmer).

## v8.8 — Bilinguisme français / anglais (14/12/2026)

- **Dictionnaire unique** : `i18n/fr_en.py` (≈ 375 entrées, interface + libellés venant de la base : champs de la fiche, états, revêtements…). Les clés avec `{}` sont des modèles à parties variables. `python3 i18n/build.py index.html <app>/lib/i18n_data.dart` régénère le dictionnaire du web et du mobile après toute modification.
- **Web** : bouton FR/EN sous le bouton d'administration ; choix mémorisé (localStorage `km_lang`), sinon langue du navigateur (anglais si le navigateur est en anglais, français sinon). Le code reste écrit en français : un traducteur à la volée remplace chaque texte affiché (texte, title, placeholder) ; retour au français sans rechargement. Les noms de lieux et de rues, les descriptions saisies et les étiquettes de la carte ne sont jamais traduits. Dates et nombres au format de la langue (1,58 km / 1.58 km ; 1:4 256 / 1:4,256).
- **Mobile** : `lib/i18n.dart` (`tr`, `trf`, `setLang`, `loadLang`) ; bouton FR/EN sous le bouton d'administration ; choix enregistré dans le téléphone, sinon langue du système. Le changement redessine toute l'application sans perdre la position de la carte.
- Test web (anglais) : aucun texte français restant à l'écran hormis les noms et les données saisies ; aller-retour FR → EN → FR vérifié.
- Pour ajouter un texte : l'écrire en français dans le code (mobile : l'entourer de `tr()` ou `trf()`), l'ajouter avec sa traduction dans `fr_en.py`, puis lancer `build.py`.

## v9 — Recherche par arrondissement, GNSS, itinéraires et guidage, achats hors ligne, nouvelle interface (15/12/2026)

### Base de données
- **Recherche** : fonction `km_search(q, near_lon, near_lat, lim)` — localités, POI, lieux de culte, adresses, rues et unités administratives, insensible aux accents (`km_norm` = unaccent + minuscules, index trigrammes). Chaque résultat porte son **arrondissement**, son département et sa région (table `km_admin_lookup`, géométries rendues valides). Classement : nom exact, puis début de nom, puis importance (ville > village > POI), puis proximité de l'utilisateur. `km_where(lon, lat)` donne l'arrondissement d'un point.
- **Graphe routier** (schéma `km_rt`, pgRouting 3.4) : le réseau `road_cameroun` découpé aux intersections (sommets partagés), soit 649 119 tronçons et 530 015 nœuds. Coûts en secondes : voiture selon le type, la vitesse limite, l'état (mauvais ×0,7, très mauvais ×0,5, en travaux ×0,6, impraticable exclu) et le revêtement ; sens unique respecté ; à pied 4,7 km/h (autoroutes exclues).
- `km_route(lon1, lat1, lon2, lat2, mode)` : Dijkstra bidirectionnel dans l'emprise du trajet (réseau principal + environs du départ et de l'arrivée au-delà de 40 km), étapes de guidage (manœuvre, rue, distance, durée). Mesures : trajet urbain à Yaoundé < 1 s ; Yaoundé → Douala (242 km) ≈ 7 s.
- **Mise à jour du graphe** après des modifications de routes : relancer la construction (tables `km_rt.vc`, `km_rt.edges`, `km_rt.nodes`) — voir la procédure ci-dessous.
- **Achats hors ligne** : les 360 arrondissements sont téléchargeables. Yaoundé I gratuit ; 1 000 FCFA pour Yaoundé II–VII et Douala I–VI ; 500 FCFA ailleurs (colonne `km_offline_areas.price_xaf`, modifiable). Licence par téléphone (`km_licences`, empreinte SHA-256 du jeton secret de l'appareil), paiements (`km_payments`). Les fonctions de téléchargement `km_offline_layer/points/admin` exigent désormais le jeton pour une zone payante (erreur `KM_ACHAT_REQUIS`). Restauration d'un achat sur un nouveau téléphone par sa référence `KM-…` (3 transferts au plus).
- **Edge Function `kamermap-pay`** (Flutterwave Standard) : `init` (lien de paiement — Mobile Money MTN/Orange, carte, USSD, virement), `return` (page de retour bilingue + vérification), `status`, `webhook`. Le montant est lu en base et chaque paiement est revérifié auprès de l'API Flutterwave avant d'ouvrir l'accès.

### Configuration Flutterwave (à faire une fois)
1. Supabase > Edge Functions > Secrets : `FLW_SECRET_KEY` (clé secrète FLWSECK-…), `FLW_WEBHOOK_HASH` (un mot secret de votre choix), facultatif `FLW_DEFAULT_EMAIL` (e-mail de l'entreprise, utilisé si le client n'en donne pas).
2. Flutterwave > Settings > Webhooks : URL `https://auqdkvyrlryfffcncwha.supabase.co/functions/v1/kamermap-pay?action=webhook`, « Secret hash » = la même valeur que `FLW_WEBHOOK_HASH`.
3. Flutterwave > Settings > Business preferences : décocher « Enable Dashboard Payment Options » pour que la liste des moyens de paiement envoyée par KamerMap soit appliquée.
4. Tester d'abord avec les clés de test (FLWSECK_TEST-…), puis passer aux clés de production.
La clé publique (FLWPUBK-…) n'est pas utilisée : avec le flux « Standard », tout passe par le serveur.

### Web (index.html)
- Recherche serveur : arrondissement et département sous chaque résultat, distance, bouton « Itinéraire ».
- GNSS : suivi continu, point pulsé, cône de direction, **cercle de précision** en mètres, pastille de qualité (± m) ; suivi automatique interrompu au moindre glissement, bouton pour recentrer.
- Itinéraire : panneau départ / destination (recherche, « Ma position », choix sur la carte), voiture / à pied, inversion, résumé (durée, distance, heure d'arrivée), feuille de route ; clic droit (appui long sur mobile) sur la carte : arrondissement du point, « Itinéraire vers ici » / « Partir d'ici ».
- Guidage : bandeau de manœuvre (distance, rue, manœuvre suivante), barre d'arrivée (temps restant, distance, heure), annonces vocales FR/EN (synthèse du navigateur), recalcul automatique hors itinéraire, écran maintenu allumé.
- Design : verre dépoli, ombres douces, vert KamerMap, animations courtes (apparitions, tracé de l'itinéraire, repères), respect de « réduire les animations ».

### Mobile (Flutter)
- Mêmes fonctions : `nav.dart` (GNSS, itinéraire, guidage, voix `flutter_tts`, écran allumé `wakelock_plus`), `route_ui.dart`, `glass.dart`, `search.dart` (km_search), `offline_sheet.dart` (liste des 360 arrondissements, achat, restauration).
- Paiement : la page Flutterwave s'ouvre dans le navigateur ; au retour (lien `kamermap://pay-callback` ou retour manuel), l'application revérifie le paiement.

### Reconstruction du graphe routier (après modification des routes)
```sql
TRUNCATE km_rt.vc, km_rt.vc_done, km_rt.edges, km_rt.e_done; DROP TABLE km_rt.nodes;
-- par lots (limite de 2 min par requête) :
SELECT km_rt.vc_chunk(1,30000); SELECT km_rt.vc_chunk(30001,60000); -- … jusqu'au dernier id
SELECT km_rt.edge_chunk(1,15000); -- … idem
-- puis recréer km_rt.nodes (voir la migration km_routing_tables / la requête de création des nœuds)
```

## 4. Points à tester / améliorer (prochaines sessions)

### Performance
- [ ] Vitesse d'apparition de la basemap au premier chargement
- [ ] Fluidité du pan/zoom avec beaucoup de bâtiments (3.5M entités)
- [ ] Temps de réponse des RPC sur grands bbox

### Style
- [ ] Vérifier la fidélité des couleurs QML vs rendu Leaflet
- [ ] Ajuster les largeurs de routes si toujours trop fines/épaisses
- [ ] Tester l'effet 3D des bâtiments (drop-shadow)
- [ ] Vérifier que les geonames apparaissent aux bonnes échelles

### Fonctionnel
- [ ] Tester la recherche sur tous les types (geonames, POI, admin)
- [ ] Vérifier les popups sur tous les types d'objets
- [ ] Tester la géolocalisation
- [ ] Tester les toggles on/off de toutes les couches
- [ ] Vérifier que les emojis POI sont pertinents

### Couches non encore intégrées
- `utility_p` (46k) — poteaux électriques, etc.
- `natural_p` (542k) — arbres, pics — très volumineux
- `utility_a` (151) — zones utilitaires
- `utility_l` (86) — lignes utilitaires

---

## 5. Repères techniques pour reprise

### Fichiers clés
- **App** : `C:\Users\LENOVO\Desktop\kmer_map\index.html`
- **Styles QGIS** : `C:\Users\LENOVO\Desktop\projet_misael\Style_misael\*.qml`
- **Ce document** : `C:\Users\LENOVO\Desktop\kmer_map\travaux.md`

### Pour modifier les styles
Éditer les fonctions/constantes dans `index.html` :
- **Routes** : `rdS(type, zoom)` lignes ~177-192
- **Eau lignes** : `wlS(type, zoom)` ligne ~163
- **Occupation du sol** : objet `LU` ligne ~158
- **Naturel** : objet `NA` ligne ~159
- **Eau surfaces** : objet `WA` ligne ~160
- **Bâtiments** : constantes `BLD_F`, `BLD_O` ligne ~196
- **POI zones** : objet `POI_A` ligne ~206
- **Transport zones** : objet `TR_A` ligne ~209
- **Traffic zones** : objet `TF_A` ligne ~212
- **Road labels** : `rdLabelMinZ()` lignes ~199-203
- **Geoname labels** : CSS `.gl-*` lignes ~64-82
- **Geoname visibilité** : objet `GN_VIS` ligne ~154

### Pour ajouter une couche
1. Ajouter une entrée dans `CFG` (ligne ~374)
2. Ajouter le loader correspondant dans `TILE_LOADERS`, `PT_LOADERS` ou `STATIC_LOADERS`
3. Créer une fonction RPC sur Supabase si nécessaire
4. Optionnel : ajouter dans `LEG` pour la légende

### Pour modifier la grille de tuiles
- Tailles de cellules : `csz(z)` ligne ~217
- Buffer overlap : `buf=cs*.06` dans `refreshTL` ligne ~234
- Purge distance : `cx<x0-2||cx>x1+2...` ligne ~230

### Supabase SQL Pooler
```bash
PSQL="/c/Program Files/PostgreSQL/17/bin/psql.exe"
CONN="postgresql://postgres.auqdkvyrlryfffcncwha:[PASSWORD]@aws-1-eu-west-1.pooler.supabase.com:5432/postgres"
"$PSQL" "$CONN"
```
