// Fonction Netlify PROGRAMMÉE : récap journalier Odoo → WhatsApp (via Kapso), chaque soir 19 h Dakar.
// Lecture seule dans Odoo (search_read / search_count), 0 ligne de Python Odoo.
// Envoi = modèle Meta RECAP_MODELE (défaut « recap_journalier » ; « recap_journalier_v2 » = présentation en blocs),
// catégorie UTILITY, 6 variables d'une ligne chacune (Meta refuse les retours à la ligne dans une variable),
// car Pape et Mamadou ne sont pas forcément dans la fenêtre de 24 h.
//
// Variables Netlify : ODOO_URL, ODOO_API_KEY (déjà là) + KAPSO_API_KEY, RECAP_PHONE_ID
// (1528132533720268 = le 76 ; numéro d'essai pour les tests), RECAP_DESTINATAIRES
// ("+221777494934,+221762244445"), RECAP_ACTIF ("oui" pour envoyer, sinon simple calcul).
// Test manuel en local : node recap-journalier.mjs [AAAA-MM-JJ]  → affiche le message, n'envoie rien.

export const config = { schedule: '0 19 * * *' }; // UTC = heure de Dakar

const fcfa = (n) => `${Math.round(n || 0).toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ')} FCFA`;
const one = (s, n = 900) => String(s).replace(/\s*\n\s*/g, ' ; ').replace(/ {4,}/g, ' ').slice(0, n) || 'rien';

async function odoo(model, method, body) {
  const r = await fetch(`${process.env.ODOO_URL}/json/2/${model}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ODOO_API_KEY}` },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Odoo ${model}.${method} ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
const sr = (m, domain, fields, extra = {}) => odoo(m, 'search_read', { domain, fields, ...extra });

export async function construireRecap(jour) {
  const d0 = `${jour} 00:00:00`, d1 = `${jour} 23:59:59`;
  const [y, m, d] = jour.split('-');
  const ilya2j = new Date(Date.parse(`${jour}T19:00:00Z`) - 48 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
  const ilya7j = new Date(Date.parse(`${jour}T19:00:00Z`) - 7 * 86400e3).toISOString().slice(0, 19).replace('T', ' ');

  // Requêtes l'une après l'autre : Odoo Online renvoie 429 si on les lance en parallèle.
  const requetes = [
    () => sr('helpdesk.ticket', [['create_date', '>=', d0], ['create_date', '<=', d1]], ['ticket_ref', 'partner_id', 'priority']),
    () => sr('helpdesk.ticket', [['stage_id.fold', '=', false]], ['ticket_ref']),
    () => sr('crm.lead', [['type', '=', 'opportunity'], ['create_date', '>=', d0], ['create_date', '<=', d1]], ['name', 'team_id']),
    () => sr('crm.lead', [['type', '=', 'opportunity'], ['active', '=', true], ['stage_id.is_won', '=', false]], ['expected_revenue']),
    () => sr('sale.order', [['state', '=', 'sent'], ['write_date', '>=', d0], ['write_date', '<=', d1]], ['name', 'amount_total']),
    () => sr('sale.order', [['state', '=', 'sale'], ['date_order', '>=', d0], ['date_order', '<=', d1]], ['name', 'partner_id', 'amount_total']),
    () => sr('account.payment', [['payment_type', '=', 'inbound'], ['date', '=', jour], ['state', 'in', ['in_process', 'paid']]], ['amount', 'journal_id']),
    () => sr('helpdesk.ticket', [['stage_id.fold', '=', false], ['user_id', '=', false], ['create_date', '<', ilya2j]], ['ticket_ref']),
    () => sr('sale.order', [['state', '=', 'sent'], ['write_date', '<', ilya7j]], ['name']),
  ];
  const res = [];
  for (const q of requetes) res.push(await q());
  const [savNew, savOpen, leadsNew, leadsOpen, devisEnv, cmds, pays, savVieux, devisVieux] = res;

  const urg = savNew.filter((t) => t.priority === '3').length;
  const court = (ref) => String(ref || '').replace(/^SAV-\d{4}-/, '');
  const p2 = savNew.length
    ? `${savNew.length} nouveau(x) : ${savNew.map((t) => court(t.ticket_ref)).join(', ')}${urg ? ` (${urg} urgent)` : ''} · ${savOpen.length} ouvert(s)`
    : `Aucun nouveau · ${savOpen.length} ouvert(s)`;
  const p3 = `${leadsNew.length} nouvelle(s) · ${leadsOpen.length} en cours (${fcfa(leadsOpen.reduce((s, l) => s + l.expected_revenue, 0))})`;
  const p4 = `${devisEnv.length} envoyé(s) · ${cmds.length} confirmée(s)` +
    (cmds.length ? ` : ${cmds.map((c) => `${c.name} ${fcfa(c.amount_total)}`).join(', ')}` : '');
  const tot = pays.reduce((s, p) => s + p.amount, 0);
  const p5 = pays.length ? `${fcfa(tot)} (${pays.length} paiement(s))` : '0 FCFA';
  const alertes = [];
  if (savVieux.length) alertes.push(`${savVieux.length} SAV sans responsable depuis 48 h : ${savVieux.map((t) => court(t.ticket_ref)).sort().join(', ')}`);
  if (devisVieux.length) alertes.push(`${devisVieux.length} devis sans réponse depuis 7 j : ${devisVieux.map((s) => s.name).join(', ')}`);

  return [jourFr(jour), p2, p3, p4, p5, alertes.join(' · ') || 'Rien'].map((x) => one(x));
}

const JOURS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const jourFr = (jour) => { const [y, m, d] = jour.split('-'); return `${JOURS[new Date(`${jour}T12:00:00Z`).getUTCDay()]} ${d}/${m}/${y}`; };

// Récap du MATIN pour un membre de l'équipe, sur son périmètre, sans montants.
// perimetre : tout | sav | croix (équipe CRM 1 « Pharmacies ») | amenagement (équipe CRM 4 « Agencement »).
// Renvoie les 5 variables du modèle « recap_matin » : prénom, date, en cours, arrivé depuis hier, priorités.
export async function construireMatin(prenom, perimetre, jour) {
  const maintenant = `${jour} 08:00:00`;
  const hier = new Date(Date.parse(`${jour}T08:00:00Z`) - 86400e3).toISOString().slice(0, 19).replace('T', ' ');
  const ilya2j = new Date(Date.parse(`${jour}T08:00:00Z`) - 2 * 86400e3).toISOString().slice(0, 19).replace('T', ' ');
  const ilya3j = new Date(Date.parse(`${jour}T08:00:00Z`) - 3 * 86400e3).toISOString().slice(0, 19).replace('T', ' ');
  const court = (ref) => String(ref || '').replace(/^SAV-\d{4}-/, '');
  // « 0003 Pharmacie Lydior » : numéro + client, 4 au plus puis « + N autres ».
  const nomClient = (r) => (Array.isArray(r.partner_id) ? r.partner_id[1] : String(r.name || '').split(/ [–-] /).pop()).split(',')[0].slice(0, 40);
  const liste = (rows, ref) => rows.slice(0, 4).map((r) => `${ref(r)} ${nomClient(r)}`).join(', ') + (rows.length > 4 ? ` + ${rows.length - 4} autres` : '');
  const tSav = (t) => court(t.ticket_ref);
  const tLead = (l) => `n° ${l.id}`;
  const parRef = (x, y) => (x.ticket_ref || '') < (y.ticket_ref || '') ? -1 : 1;
  const voitSav = perimetre === 'tout' || perimetre === 'sav';
  const equipe = { croix: 1, amenagement: 4 }[perimetre];
  const voitCrm = perimetre === 'tout' || !!equipe;
  const enCours = [], nouveau = [], prio = [];

  if (voitSav) {
    const ouverts = await sr('helpdesk.ticket', [['stage_id.fold', '=', false]], ['ticket_ref', 'priority', 'user_id', 'create_date', 'partner_id']);
    ouverts.sort(parRef);
    enCours.push(`${ouverts.length} SAV${perimetre === 'sav' && ouverts.length ? ` : ${liste(ouverts, tSav)}` : ''}`);
    const n = ouverts.filter((t) => t.create_date >= hier && t.create_date < maintenant);
    nouveau.push(n.length ? `${n.length} SAV : ${liste(n, tSav)}` : 'Aucun SAV');
    const urg = ouverts.filter((t) => t.priority === '3');
    const seuls = ouverts.filter((t) => !t.user_id && t.create_date < ilya2j && t.priority !== '3');
    if (urg.length) prio.push(`SAV urgents : ${liste(urg, tSav)}`);
    if (seuls.length) prio.push(`SAV sans responsable depuis 48 h : ${liste(seuls, tSav)}`);
  }
  if (voitCrm) {
    const dom = [['type', '=', 'opportunity'], ['stage_id.is_won', '=', false]];
    if (equipe) dom.push(['team_id', '=', equipe]);
    const leads = await sr('crm.lead', dom, ['id', 'stage_id', 'create_date', 'partner_id', 'name']);
    enCours.push(`${leads.length} opportunité(s)`);
    const n = leads.filter((l) => l.create_date >= hier && l.create_date < maintenant);
    nouveau.push(n.length ? `${n.length} opportunité(s) : ${liste(n, tLead)}` : 'Aucune opportunité');
    const sansSuite = leads.filter((l) => l.stage_id && l.stage_id[0] === 1 && l.create_date < ilya3j);
    if (sansSuite.length) prio.push(`${sansSuite.length} opportunité(s) à relancer (1er contact depuis 3 j) : ${liste(sansSuite, tLead)}`);
  }
  return [prenom, jourFr(jour), enCours.join(' · ') || 'Rien', nouveau.join(' · ') || 'Rien', prio.join(' · ') || 'Rien'].map((x) => one(x));
}

export async function envoyer(to, params, modele) {
  const r = await fetch(`https://api.kapso.ai/meta/whatsapp/v24.0/${process.env.RECAP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': process.env.KAPSO_API_KEY },
    body: JSON.stringify({
      messaging_product: 'whatsapp', to, type: 'template',
      template: { name: modele, language: { code: 'fr' },
        components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] },
    }),
  });
  return { to, status: r.status, body: (await r.text()).slice(0, 200) };
}

export default async () => {
  const jour = new Date().toISOString().slice(0, 10);
  const params = await construireRecap(jour);
  if (process.env.RECAP_ACTIF !== 'oui') { console.log('RECAP (non envoyé)', params); return; }
  const dest = (process.env.RECAP_DESTINATAIRES || '').split(',').map((s) => s.trim()).filter(Boolean);
  const modele = process.env.RECAP_MODELE || 'recap_journalier';
  for (const to of dest) console.log(await envoyer(to, params, modele));
};

// Exécution locale : node recap-journalier.mjs 2026-12-28
if (process.argv[1] && process.argv[1].endsWith('recap-journalier.mjs')) {
  construireRecap(process.argv[2] || new Date().toISOString().slice(0, 10)).then((p) => {
    console.log(`📊 *Récap Diaw Design Déco*\n📅 ${p[0]}\n\n🛠️ *SAV*\n${p[1]}\n\n📝 *Demandes de devis*\n${p[2]}\n\n📄 *Devis et commandes*\n${p[3]}\n\n💰 *Encaissements du jour*\n${p[4]}\n\n⚠️ *À surveiller*\n${p[5]}\n\n_Détails dans Odoo._`);
  });
}
