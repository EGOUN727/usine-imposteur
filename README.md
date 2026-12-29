# L'Usine Imposteur 👹🏭

Jeu d'horreur multijoueur dans le navigateur : un mélange d'Among Us et de Poppy Playtime.

## Les règles
- **Jouer en ligne** : partie publique, lancée après 25 s, les bots remplissent les places vides (phrases toutes faites, pas de texte libre). **Salon privé** : de 3 à 10 joueurs avec un code ou un lien. L'un des joueurs est un **monstre déguisé**. Une partie dure **5 minutes** maximum.
- **Acte 1** : trouver les 2 premiers chiffres du code.
- **Acte 2** : panne de courant ! Il faut réparer le disjoncteur (salle des machines, sinon retour après 45 s). Les 2 derniers indices apparaissent.
- **Acte 3** : après le bon code, la porte met 20 s à s'ouvrir et le monstre est enragé. **Tous** les ouvriers vivants doivent sortir.
- Le monstre se transforme quand il veut, aussi longtemps qu'il veut, et sans pseudo. Redevenu humain, il a les **yeux rouges pendant 10 s**.
- **Le sacrifice (une seule fois par partie)** : touche V ou 🩸. Vote de 15 s ; si la majorité dit oui, 30 s de discussion, puis la roue désigne quelqu'un, qui choisit qui meurt. Si c'est le monstre, les ouvriers gagnent. Sinon, un innocent est mort. Le chrono est arrêté pendant le sacrifice.
- Un ouvrier attrapé devient une **poupée** : un ami a 45 s pour le découdre. La deuxième fois, c'est définitif.
- **Flash** (piles à ramasser) : aveugle le monstre 4 s, ou teste un suspect (yeux rouges si c'est lui).
- Les morts peuvent **hanter** les lumières. On gagne de l'XP pour débloquer des chapeaux.

Tous ces temps se règlent en bas de `shared/map.js`.

## Les commandes
ZQSD/WASD : bouger · Souris : regarder · Maj : courir · E : agir (maintenir pour réparer ou sauver) · F : flash · M : plan · V : sacrifice · Entrée : chat · Échap : paramètres.
Monstre : maintenir T pour se transformer, F pour attraper, G pour saboter.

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
