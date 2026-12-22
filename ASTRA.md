# Jouer contre Astra

Cette première version oppose les Déferlants du joueur aux Exilés d'Astra.
Elle permet les constructions, recrutements, améliorations, changements
d'âge, déplacements et attaques, ainsi que les pouvoirs des Exilés : mutation
du Mage en Aramil, sorts du Mage et d'Aramil, invocation du Titan, assaut du
Nain et vol automatique du Gobelin. Une victoire n'est pas garantie.

Installez [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli-windows)
et les dépendances du projet. Dans PowerShell, avant de démarrer Streamlit :

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
az login
$env:LAST_WAR_AZURE_ENDPOINT = "<votre endpoint Azure se terminant par /openai/v1>"
$env:LAST_WAR_AZURE_DEPLOYMENT = "<nom du déploiement>"
.\.venv\Scripts\python.exe -m streamlit run app.py
```

Connectez-vous avec un compte disposant des autorisations nécessaires sur le
déploiement. L'application utilise la session Azure CLI et ne nécessite plus
de clé API. Sélectionnez **Astra 6.3** dans le menu contre l'IA.
Après trois actions refusées ou une erreur Azure, la partie est mise en pause
et un bouton permet de réessayer. Les actions acceptées figurent dans le
journal et la sauvegarde du jeu.

Chaque décision appelle Azure. Les données visibles par Astra et les règles
nécessaires sont transmises au service ; les plans privés, la trésorerie et
les unités invisibles de l'adversaire sont exclus. L'option `store: false`
est envoyée, mais ne garantit pas l'absence de conservation par le service.
Les appels peuvent être facturés : **le jeu ne bloque pas les dépenses à
20 $**. Vérifiez le tarif et les règles de votre entreprise avant utilisation.

Le client utilise les paramètres de proxy HTTPS présents dans l'environnement.
Utilisez uniquement un proxy approuvé par votre entreprise : les données de
partie et les jetons d'authentification transitent par ce chemin. Si le jeu
indique une erreur DNS, vérifiez l'adresse du service et votre connexion au
réseau ou au VPN de l'entreprise. Vous pouvez tester la résolution locale
sans envoyer de jeton ni appeler le modèle :

```powershell
Resolve-DnsName "<nom du serveur Azure>"
```

Un proxy peut résoudre le nom côté réseau même si ce test local échoue.
Si la connexion échoue toujours, contactez votre équipe informatique.
