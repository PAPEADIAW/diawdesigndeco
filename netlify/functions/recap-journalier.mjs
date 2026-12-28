// Fonction Netlify PROGRAMMÉE : récap journalier Odoo → WhatsApp (via Kapso), chaque soir 19 h Dakar.
// Lecture seule dans Odoo (search_read / search_count), 0 ligne de Python Odoo.
// Envoi = modèle Meta « recap_journalier » (catégorie UTILITY, 6 variables, une ligne chacune),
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
  const p2 = savNew.length
    ? `${savNew.length} nouveau(x) (${savNew.map((t) => t.ticket_ref).join(', ')})${urg ? `, dont ${urg} urgent(s)` : ''} ; ${savOpen.length} ouvert(s) au total`
    : `aucun nouveau ; ${savOpen.length} ouvert(s) au total`;
  const p3 = `${leadsNew.length} nouvelle(s) ; ${leadsOpen.length} en cours (${fcfa(leadsOpen.reduce((s, l) => s + l.expected_revenue, 0))} estimés)`;
  const p4 = `${devisEnv.length} devis envoyé(s) ; ${cmds.length} commande(s) confirmée(s)` +
    (cmds.length ? ` (${cmds.map((c) => `${c.name} ${fcfa(c.amount_total)}`).join(', ')})` : '');
  const tot = pays.reduce((s, p) => s + p.amount, 0);
  const p5 = pays.length ? `${fcfa(tot)} (${pays.length} paiement(s))` : '0 FCFA';
  const alertes = [];
  if (savVieux.length) alertes.push(`${savVieux.length} SAV sans responsable depuis plus de 48 h (${savVieux.map((t) => t.ticket_ref).join(', ')})`);
  if (devisVieux.length) alertes.push(`${devisVieux.length} devis sans réponse depuis plus de 7 j (${devisVieux.map((s) => s.name).join(', ')})`);

  return [`${d}/${m}/${y}`, p2, p3, p4, p5, alertes.join(' ; ') || 'rien'].map((x) => one(x));
}

async function envoyer(to, params) {
  const r = await fetch(`https://api.kapso.ai/meta/whatsapp/v24.0/${process.env.RECAP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': process.env.KAPSO_API_KEY },
    body: JSON.stringify({
      messaging_product: 'whatsapp', to, type: 'template',
      template: { name: 'recap_journalier', language: { code: 'fr' },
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
  for (const to of dest) console.log(await envoyer(to, params));
};

// Exécution locale : node recap-journalier.mjs 2026-12-28
if (process.argv[1] && process.argv[1].endsWith('recap-journalier.mjs')) {
  construireRecap(process.argv[2] || new Date().toISOString().slice(0, 10)).then((p) => {
    console.log(`Récap Diaw Design Déco du ${p[0]}\nSAV : ${p[1]}\nDemandes de devis : ${p[2]}\nDevis et commandes : ${p[3]}\nEncaissements du jour : ${p[4]}\nÀ surveiller : ${p[5]}\nDétails dans Odoo.`);
  });
}
