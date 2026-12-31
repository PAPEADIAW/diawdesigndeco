// Fonction Netlify PROGRAMMÉE : récap du MATIN pour l'équipe, chaque jour 8 h Dakar (UTC).
// Chacun reçoit ses fiches selon son périmètre, sans montants. Lecture seule dans Odoo, 0 ligne de Python.
// Modèle Meta « recap_matin » (UTILITY, 5 variables d'une ligne : prénom, date, en cours, arrivé depuis hier, priorités).
//
// Variables Netlify (en plus de celles du récap du soir) :
//   RECAP_MATIN_EQUIPE = "Pape|+221777494934|tout;Mamadou|+221762244445|tout;…"
//     périmètre : tout | sav | croix | amenagement
//   RECAP_MATIN_MODELE = nom du modèle Meta (défaut « recap_matin »).
//   RECAP_MATIN_ACTIF = "oui" pour envoyer (sinon le récap est seulement calculé et écrit dans les journaux).
// Les numéros restent dans Netlify, pas dans ce dépôt public.

import { construireMatin, envoyer } from './recap-journalier.mjs';

export const config = { schedule: '0 8 * * *' };

export default async () => {
  const jour = new Date().toISOString().slice(0, 10);
  const equipe = (process.env.RECAP_MATIN_EQUIPE || '').split(';').map((x) => x.split('|').map((s) => s.trim())).filter((x) => x.length === 3);
  for (const [prenom, tel, perimetre] of equipe) {
    try {
      const params = await construireMatin(prenom, perimetre, jour);
      if (process.env.RECAP_MATIN_ACTIF !== 'oui') { console.log('MATIN (non envoyé)', prenom, params); continue; }
      console.log(prenom, await envoyer(tel, params, process.env.RECAP_MATIN_MODELE || 'recap_matin'));
    } catch (e) { console.log('ERREUR', prenom, String(e).slice(0, 200)); }
  }
};
