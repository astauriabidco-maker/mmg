# Objectifs de production atelier

Le bureau (permission SALES_EDIT), dans Commandes atelier > Préparation bureau,
utilise « Définir un objectif ». Il choisit un intitulé libre, un opérateur habilité,
un poste, une quantité de pièces bonnes, une date et une période (jour ou 7 jours).
Les positions sélectionnées définissent exactement les ouvrages concernés :
aucune catégorie de produit n’est imposée et aucun mélange n’est compté implicitement.
Plusieurs objectifs peuvent suivre des types différents, séparément.

Le chef d’atelier consulte les objectifs dans Répartition atelier. L’opérateur
consulte les siens dans Mes tâches opérateur et dans sa vue de poste.
Les barres affichent quantité, cible, pourcentage et reste. Les objectifs terminés
ou archivés restent consultables dans Historique. Pour corriger un objectif,
le bureau l’archive puis définit son remplacement.

Le réalisé est la somme des pièces bonnes déclarées par cet opérateur à ce poste,
pour les positions choisies et pendant la période (calendrier Europe/Paris).
Les rebuts, les temps de présence et la participation comme aide ne donnent
pas de crédit de quantité. Un changement d’affectation ne déplace pas le réalisé.
Un request_id rend chaque déclaration et chaque création réessayable sans doublon.
Deux objectifs actifs ne peuvent pas couvrir le même opérateur, poste, ouvrage et période.
Les anciennes déclarations cumulées sont relues sous forme de deltas.

Les objectifs se rafraîchissent toutes les 15 secondes et après les déclarations.
Une indisponibilité affiche une erreur, sans remplacer le réalisé par zéro.

## Urgences

- Orange : priorité élevée/urgente, échéance aujourd’hui ou demain, attente.
- Rouge : échéance dépassée, blocage ou estimation dépassée.
- Rouge anticipé : opération prioritaire (priorité >= 50), à échéance aujourd’hui,
  avec moins de 50 % de pièces bonnes réalisées. Le libellé explique cette règle.
- Une opération terminée ne conserve pas ses alertes d’urgence.
- Le point d’alerte retard/risque pulse trois fois lentement. Le réglage système
  de réduction des animations supprime cette animation.

Les dates de commande restent des dates calendaires. Ce signal n’est pas une
prévision horaire de fin ni un calcul de rentabilité.

## Schéma et validation

Migration préparée : i8e2f6a0b354, après h7d1e5f9a243, table workshop_production_goals.
Aucune migration ni déploiement n’est effectué contre une base existante pendant
la validation. Le schéma devra être mis à jour lors de l’activation de la version.

Tests synthétiques : tests/test_workshop_goals.py, tests/test_workshop_execution.py,
frontend_v2/tests/workshop-urgency.test.js et recette Playwright avec
frontend_v2/playwright.goals.config.js (Chrome local, port isolé 5184).
Toutes les validations passent par le lanceur local à budget suivi.
