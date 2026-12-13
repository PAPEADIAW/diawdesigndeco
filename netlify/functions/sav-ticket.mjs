// Crée un ticket SAV dans Odoo (app Assistance) depuis le formulaire /sav
// et renvoie au navigateur le vrai numéro Odoo (ex. SAV-2026-0042).
// Variables d'environnement à saisir dans Netlify (jamais dans le code) :
//   ODOO_URL      https://diaw-design-deco-test.odoo.com   (TEST d'abord, la réelle après accord)
//   ODOO_API_KEY  clé API Odoo de l'utilisateur technique
//   ODOO_TEAM_ID  id de l'équipe SAV dans Odoo (1 sur TEST)
// Si Odoo ne répond pas, le site garde son ancien fonctionnement (numéro local + Netlify Forms).
const TAGS = {
  croix: 'Croix LED', enseigne: 'Enseigne lumineuse', mobilier: 'Mobilier & rayonnage',
  facade: 'Habillage façade', eclairage: 'Éclairage & électricité', autre: 'Autre équipement',
};
const TAG_SITE = 'Canal : site web';
const PRIO = { urgent: '3', normal: '1', entretien: '0' };

async function odoo(model, method, body) {
  const r = await fetch(`${process.env.ODOO_URL}/json/2/${model}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ODOO_API_KEY}` },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Odoo ${model}.${method} ${r.status}`);
  return r.json();
}
const clean = (s, n = 500) => String(s || '').trim().slice(0, n);
const esc = (s) => clean(s, 2000).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br/>');

export default async (req) => {
  if (req.method !== 'POST') return new Response('Méthode refusée', { status: 405 });
  if (!process.env.ODOO_URL || !process.env.ODOO_API_KEY) return Response.json({ ok: false }, { status: 503 });
  const d = await req.json().catch(() => ({}));
  if (d['bot-field']) return Response.json({ ok: false }, { status: 400 }); // robot
  for (const k of ['officine', 'nom', 'telephone', 'ville']) {
    if (!clean(d[k])) return Response.json({ ok: false, error: `Champ manquant : ${k}` }, { status: 400 });
  }
  try {
    const tel = clean(d.telephone, 40);
    const found = await odoo('res.partner', 'search_read', { domain: [['phone', '=', tel]], fields: ['id'], limit: 1 });
    const partnerId = found.length ? found[0].id
      : (await odoo('res.partner', 'create', { vals_list: [{ name: clean(d.officine, 120), phone: tel, city: clean(d.ville, 120), is_company: true }] }))[0];
    const names = [TAG_SITE, ...[].concat(d.equipement || []).map((e) => TAGS[e]).filter(Boolean)];
    const tags = await odoo('helpdesk.tag', 'search_read', { domain: [['name', 'in', names]], fields: ['id'] });
    const [ticketId] = await odoo('helpdesk.ticket', 'create', { vals_list: [{
      name: clean(d.problemes, 200) || 'Demande SAV',
      team_id: Number(process.env.ODOO_TEAM_ID || 1),
      partner_id: partnerId,
      partner_phone: tel,
      priority: PRIO[d.priorite] || '1',
      tag_ids: [[6, 0, tags.map((t) => t.id)]],
      description: `<p><b>Officine :</b> ${esc(d.officine)}<br/><b>Contact :</b> ${esc(d.nom)}<br/>`
        + `<b>Téléphone :</b> ${esc(tel)}<br/><b>Ville et quartier :</b> ${esc(d.ville)}<br/>`
        + `<b>Année d'installation :</b> ${esc(d.annee)}<br/><b>Disponibilité :</b> ${esc(d.dispo)}<br/>`
        + `<b>Priorité :</b> ${esc(d.priorite_libelle)}<br/><b>Problèmes :</b> ${esc(d.problemes)}<br/>`
        + `<b>Description :</b> ${esc(d.description)}</p>`,
    }] });
    const [t] = await odoo('helpdesk.ticket', 'read', { ids: [ticketId], fields: ['ticket_ref'] });
    return Response.json({ ok: true, reference: t.ticket_ref });
  } catch (e) {
    console.error(e);
    return Response.json({ ok: false }, { status: 502 });
  }
};
export const config = { path: '/api/sav-ticket' };
