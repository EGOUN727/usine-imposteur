# L'Usine Imposteur 👹🏭

Jeu d'horreur multijoueur dans le navigateur : un mélange d'Among Us et de Poppy Playtime.

## Les règles
- De 3 à 10 joueurs dans une immense usine de jouets abandonnée. Seuls les salons privés existent : on les rejoint avec un code.
- **5 minutes** pour trouver les **4 chiffres du code** et ouvrir la porte tout au fond de l'usine.
- Le code **change à chaque partie**. Les indices sont cachés dans les pièces : post-it, tableau à craie (un calcul), machine à réparer, lettres écrites à l'envers.
- L'un des joueurs est un **monstre déguisé**. Sous sa forme humaine, il ressemble à tout le monde (avec son pseudo). Il peut :
  - mentir dans le chat (donner un faux chiffre),
  - cacher un indice ailleurs ou casser une machine (touche G),
  - se **transformer en monstre** (maintenir T). Transformé, **son pseudo disparaît** : personne ne sait qui c'est. Il est plus rapide et peut attraper les ouvriers (touche F, une attaque toutes les 3 s).
  - **redevenir humain** (maintenir T de nouveau) : son pseudo réapparaît. Il faut attendre 4 s entre deux transformations.
- On **ne peut pas tuer** le monstre. Pour gagner, il faut deviner qui c'est et ne jamais rester seul avec lui.
- **Victoire des ouvriers** : **tous** les ouvriers encore vivants sont sortis par la porte.
- **Victoire du monstre** : les 5 minutes sont écoulées alors qu'il reste quelqu'un dans l'usine, ou il a attrapé tout le monde.

## Les commandes
ZQSD ou WASD : bouger · Souris : regarder · Maj : courir · E : interagir · Entrée : chat · Clic : verrouiller la souris.
Le monstre : maintenir T pour se transformer ou redevenir humain, F pour attraper (seulement transformé), G pour saboter.

## Lancer le jeu sur ton ordinateur
1. Installe Node.js (version 18 ou plus).
2. Dans le dossier du jeu, tape : `npm install`, puis `npm start`.
3. Ouvre http://localhost:3000 dans ton navigateur.

## Mettre le jeu en ligne gratuitement (comme Haricot Rush)
1. Crée un nouveau dépôt sur GitHub (par exemple `usine-imposteur`) et envoie-y tous les fichiers (pas le dossier `node_modules`).
2. Sur Render : New → Web Service → choisis le dépôt.
   - Build Command : `npm install`
   - Start Command : `npm start`
   - Instance Type : **Free**
3. Partage l'adresse en `.onrender.com` seulement avec tes amis. Ensuite, l'un de vous crée un salon et donne le code aux autres.

Sur l'offre gratuite de Render, le site s'endort quand personne ne joue. La première connexion peut donc prendre environ une minute.

## Les fichiers
- `server.js` : le serveur (salons, rôles, code secret, monstre, bots)
- `shared/map.js` : le plan de l'usine (pièces, couloirs, caisses, emplacements des indices)
- `public/game.js` : le jeu en 3D (Three.js), les menus et les sons
- `public/index.html` et `public/style.css` : les écrans et l'interface
