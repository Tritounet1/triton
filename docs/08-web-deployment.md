# Déploiement web autonome

Le profil `web` expose uniquement le chat, les conversations et les outils réseau. Il ne donne pas accès aux fichiers, commandes shell, projets locaux, clés configurables depuis l’interface, MCP ni tâches de fond.

## Préparer le serveur

Clonez Triton sur le VPS, installez `uv` et `pnpm`, puis construisez le client :

```sh
cd app-desktop
VITE_TRITON_DEPLOYMENT_PROFILE=web pnpm install --frozen-lockfile
VITE_TRITON_DEPLOYMENT_PROFILE=web pnpm build
```

Créez un fichier d’environnement lisible seulement par le compte de service, par exemple `/etc/triton/web.env` :

```dotenv
TRITON_DEPLOYMENT_PROFILE=web
TRITON_DATA_DIR=/var/lib/triton
TRITON_WEB_USERNAME=admin
TRITON_WEB_PASSWORD=replace-with-a-long-password
TRITON_WEB_SESSION_SECRET=replace-with-a-random-48-byte-secret
TRITON_WEB_SECURE_COOKIES=true
TRITON_WORKSPACE_TOKEN=replace-with-a-long-random-workspace-token
OPEN_ROUTER_API_KEY=replace-with-the-server-key
```

Générez le secret de session avec `openssl rand -base64 48`. Ne réutilisez jamais les clés du poste desktop. `TRITON_DATA_DIR` doit être un volume persistant, accessible uniquement au compte qui lance Triton.

Lancez ensuite l’API :

```sh
set -a; . /etc/triton/web.env; set +a
uv run uvicorn server:app --host 0.0.0.0 --port 8000
```

Le build React est servi par cette API. Une absence de `app-desktop/dist/index.html` renvoie une erreur explicite au lieu de démarrer un site incomplet.

## Docker Compose

Le dépôt fournit `Dockerfile` et `docker-compose.yml`. Ils construisent le client React dans l’image, lancent FastAPI avec un utilisateur non privilégié et conservent les données dans le volume Docker `triton-data`. Le conteneur expose son port 8000 pour que Dokploy puisse le relier à son domaine et à son HTTPS.

Pour tester localement, sans installer Python ni Node :

```sh
cp .env.example .env
```

Remplacez `TRITON_WEB_PASSWORD`, `TRITON_WEB_SESSION_SECRET` et `OPEN_ROUTER_API_KEY`, puis mettez `TRITON_WEB_SECURE_COOKIES=false` pour le test HTTP local. Lancez ensuite :

```sh
docker compose up --build -d
```

Ouvrez `http://127.0.0.1:8000`. Le port est limité à la machine hôte.

Les projets distants sont démarrés avec le service principal. Définissez donc aussi une valeur longue pour `TRITON_WORKSPACE_TOKEN` avant le lancement.

Pour Dokploy, déployez ce dépôt avec Docker Compose, configurez le domaine et HTTPS dans Dokploy, puis renseignez les mêmes variables d’environnement dans son interface. Gardez `TRITON_WEB_SECURE_COOKIES=true`, qui est la valeur par défaut, pour que la session ne soit transmise qu’en HTTPS.

## Workspaces distants

Docker Compose démarre un service isolé, sans port exposé, sans clé opérateur et sans accès au système de fichiers de l’hôte. Il possède son propre volume et ne rejoint qu’un réseau Docker interne partagé avec l’API. Définissez `TRITON_WORKSPACE_TOKEN` avec une valeur aléatoire longue. Les projets créés dans le client web utilisent alors un workspace persistant et isolé : ils peuvent être créés, renommés, supprimés et parcourus. Les conversations de projet peuvent lire, écrire, déplacer et supprimer leurs fichiers, ainsi qu’exécuter des commandes shell dans ce workspace ; les confirmations du client restent demandées avant toute action modifiante.

## Forma

Docker Compose démarre aussi `forma`, le service 3D construit depuis `forma-studio/` (voir [Intégration Forma](10-forma.md)). Il n’a ni port publié ni domaine : seul Triton le joint, par le réseau interne `forma`, à l’adresse `http://forma:3000`. Un second réseau, `forma-egress`, lui donne l’accès sortant à `registry.npmjs.org` et `api.github.com` pour lister et installer les versions de Forma ; sans lui le service tourne sur la version embarquée. Ses données (versions installées, conversations, scènes) sont dans le volume `forma-data`.

1. Générez le secret partagé avec `openssl rand -hex 32` et renseignez-le dans `FORMA_TOKEN`. Compose le transmet aux deux services ; le service refuse de démarrer sans lui, et la fonctionnalité reste désactivée dans Triton tant qu’il est vide.
2. Limitez les ressources avec `FORMA_CPUS` (2 par défaut) et `FORMA_MEM_LIMIT` (`2g` par défaut). Le moteur WASM n’est pas plafonné dans le processus : ces limites du conteneur sont la protection. `FORMA_EVAL_TIMEOUT_MS` limite chaque appel (120 s par défaut) et `FORMA_GITHUB_TOKEN`, facultatif, relève la limite de l’API GitHub pour les notes de version.
3. Sur Dokploy, n’ajoutez aucun domaine au service `forma` : s’il en avait un, le jeton serait sa seule protection. Renseignez `FORMA_TOKEN` et les limites dans les variables d’environnement de l’application Compose.

Pour mettre Forma à jour, ouvrez les Paramètres du client web : la section Forma liste les versions publiées avec leurs notes, installe celle choisie puis l’active à chaud, sans redémarrage. Triton recharge alors les outils et les instructions du moteur. L’image Docker garde une version embarquée de secours ; reconstruire le service n’efface pas les versions installées, qui sont dans le volume.

## Tritunnel

Docker Compose démarre aussi `tritunnel`, qui permet aux modèles de publier un site lancé dans un projet distant à l’adresse `https://<nom>.tunnel.tritounet.fr`, avec les outils `expose_port`, `list_tunnels` et `close_tunnel`. Son image est construite depuis `tritunnel/` : elle copie le client publié par le dépôt [Tritounet1/tritunnel](https://github.com/Tritounet1/tritunnel) sur `ghcr.io/tritounet1/tritunnel:latest` et le lance sous un petit superviseur Python.

Le service partage la pile réseau de `workspace` (`network_mode: "service:workspace"`) : son `localhost` est celui des projets, et il sort vers la passerelle par `runner-egress`. Il lance `tritunnel mcp` en mode HTTP sur le port 7070, que Triton joint comme serveur MCP intégré à l’adresse `http://workspace:7070/mcp`. Un seul processus sert toutes les conversations : les tunnels survivent à la fin d’une conversation et aux redémarrages de `triton`, mais pas à un redémarrage de `tritunnel` ou de `workspace`.

1. Renseignez `TRITUNNEL_TOKEN` avec le token de la passerelle (identique à `TRITUNNEL_TOKENS` côté passerelle). Il n’est jamais transmis au conteneur `workspace`, où les modèles exécutent leurs commandes, et Triton ne l’enregistre dans aucun fichier. `TRITUNNEL_SERVER` vaut `https://tunnel.tritounet.fr` par défaut.
2. Générez le secret partagé entre Triton et le service avec `openssl rand -hex 32` et renseignez-le dans `TRITUNNEL_MCP_TOKEN`. Sans lui, Triton n’active pas l’intégration et le service répond `401`.
3. Après un changement de `workspace`, redéployez toute l’application Compose : un service attaché au réseau d’un autre conteneur doit être recréé avec lui.

### Mettre Tritunnel à jour

Deux façons, sans redémarrer `triton` :

- **Au déploiement.** `build.pull: true` retélécharge l’image GHCR à chaque construction : un redéploiement Dokploy embarque donc le dernier client publié, sans compiler de Go. Docker Compose ne recrée que les conteneurs dont l’image a changé. Sur le serveur, `docker compose build tritunnel && docker compose up -d tritunnel` fait la même chose pour ce seul service.
- **À chaud, depuis Triton.** La section Tritunnel des Paramètres du client web affiche la version qui tourne. « Vérifier les mises à jour » télécharge le client de la dernière image publiée et le compare, octet par octet, à celui qui tourne. « Mettre à jour » l’installe dans le volume `tritunnel-data` et relance seulement le processus `tritunnel mcp` ; Triton se reconnecte alors au serveur MCP et recharge ses outils. Si le binaire est identique, rien n’est redémarré. « Revenir à la version intégrée » efface la version installée.

Une version installée à chaud survit aux redémarrages du conteneur. Elle est abandonnée dès qu’un déploiement apporte un autre client intégré, pour que l’image redevienne la référence. Toute mise à jour ferme les tunnels ouverts, qui vivent dans le processus.

Le superviseur écoute sur le port 7071 de `workspace`, protégé par le même `TRITUNNEL_MCP_TOKEN`, et Triton le joint par `TRITUNNEL_CONTROL_URL` (`http://workspace:7071`). Sans cette variable, la section des Paramètres indique que les mises à jour à chaud ne sont pas configurées. `TRITUNNEL_IMAGE` change l’image suivie, par exemple pour figer un tag `sha-…`. Un client qui s’arrête est relancé automatiquement.

Les outils Tritunnel sont des outils intégrés : ils ne demandent pas de confirmation, comme ceux de Forma. Une page « Tunnel not found » signifie qu’aucun tunnel n’est ouvert sous ce nom, « Local service unreachable » que le site ne répond pas sur le port indiqué.

## Installer Triton sur iPhone

L'instance web s'installe comme une app (PWA). Ouvre l'adresse de l'instance dans Safari, connecte-toi, puis Partager → « Sur l'écran d'accueil ». Triton s'ouvre alors en plein écran, sans barre Safari, avec sa propre icône.

Le manifest (`/manifest.webmanifest`) et les icônes (`/icons/…`) sont servis sans connexion, parce que l'iPhone les télécharge sans les cookies de session. Le reste de l'API reste privé. Sous 768 px de large, l'interface passe en mode mobile : la barre latérale devient un menu, le panneau de droite et les réglages s'ouvrent en plein écran.

## Limites et observabilité

Le profil web refuse par défaut les requêtes de plus de 12 Mio. Ajustez `TRITON_WEB_MAX_REQUEST_BYTES` dans Dokploy si nécessaire. Les requêtes web sont écrites au format JSON dans les logs Docker, avec la méthode, la route, le statut et la durée, sans contenu de conversation.

La connexion web (`POST /auth/login`) refuse aussi les essais répétés : après 5 échecs dans une fenêtre de 15 minutes, une même adresse IP reçoit `429 Too Many Requests` avec un en-tête `Retry-After` jusqu’à la fin de la fenêtre, et une connexion réussie remet son compteur à zéro. Ajustez `TRITON_WEB_LOGIN_MAX_ATTEMPTS` (5 par défaut) et `TRITON_WEB_LOGIN_WINDOW_SECONDS` (900 par défaut) si nécessaire. Le compteur est gardé en mémoire, par processus, et repart de zéro au redémarrage. L’adresse utilisée est celle du client vue par uvicorn, décrite dans la section suivante.

```sh
docker compose logs -f triton
docker compose exec triton python -m triton.logs_summary
```

Le second affichage résume les appels, tokens, outils et coûts enregistrés dans le volume persistant.

## Adresse réelle du client derrière un proxy

Derrière Traefik, la connexion TCP vient du proxy et non du navigateur. Sans réglage, tous les clients partageraient l’adresse de Traefik et cinq mauvais mots de passe bloqueraient la connexion pour tout le monde. L’image lance donc uvicorn avec `--proxy-headers` : uvicorn remplace l’adresse du pair par celle de `X-Forwarded-For`, mais seulement si la connexion vient d’une adresse listée dans `FORWARDED_ALLOW_IPS`.

La valeur par défaut, `127.0.0.1`, ne fait confiance à aucun proxy dans un conteneur : l’en-tête est ignoré et le pair TCP est utilisé. Sur Dokploy, mettez dans `FORWARDED_ALLOW_IPS` la plage du réseau Docker où tourne Traefik, `dokploy-network` par défaut. Lisez-la sur le serveur :

```sh
docker network inspect dokploy-network --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}'
```

puis renseignez par exemple `FORWARDED_ALLOW_IPS=10.0.1.0/24` dans l’interface de Dokploy. Plusieurs valeurs se séparent par des virgules. N’utilisez pas `*` : n’importe quel client pourrait alors choisir son adresse avec un faux `X-Forwarded-For` et contourner la limite. Seul Traefik doit pouvoir joindre le port 8000 du conteneur, ce qui est le cas tant que ce port n’est pas publié sur l’hôte. Pour un VPS sans Docker, derrière un proxy local, ajoutez `--proxy-headers --forwarded-allow-ips 127.0.0.1` à la commande uvicorn.

## Sauvegarde du volume

Créez une archive depuis la machine qui héberge Docker :

```sh
mkdir -p backups
docker compose exec -T triton tar -C /data -czf - . > backups/triton-data.tar.gz
```

Pour restaurer, arrêtez le service, videz le volume puis réinjectez l’archive :

```sh
docker compose down
docker compose run --rm --no-deps triton sh -c 'rm -rf /data/*'
cat backups/triton-data.tar.gz | docker compose run --rm -T --no-deps triton tar -C /data -xzf -
docker compose up -d
```

Conservez les archives dans un stockage chiffré et distinct du VPS.
