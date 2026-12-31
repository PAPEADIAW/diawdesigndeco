// Fonction Netlify /api/agent-fiches : lecture des fiches pour l'équipe, depuis l'agent WhatsApp (Kapso).
// Lecture seule. 0 ligne de Python dans Odoo : tout passe par l'API JSON-2.
// Appelée uniquement par la fonction Kapso « ddd-equipe », après vérification que le numéro
// qui écrit est celui d'un membre de l'équipe. En-tête X-DDD-Key = AGENT_KEY.
//
// Corps : { "action": "liste" }                      → 10 dernières demandes WhatsApp (tickets + opportunités)
//         { "action": "voir", "reference": "SAV-2026-0003" | "Opportunité 123" | "123" }

const TAG_WHATSAPP = 8; // helpdesk.tag « Canal : WhatsApp » (base réelle)

async function odoo(model, method, body) {
  const r = await fetch(`${process.env.ODOO_URL}/json/2/${model}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ODOO_API_KEY}` },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Odoo ${model}.${method} ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

const clean = (s, n = 200) => (s === undefined || s === null || s === false ? '' : String(s)).trim().slice(0, n);
const m2o = (v) => (Array.isArray(v) ? v[1] : '');
const jour = (s) => clean(s, 16).replace(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}).*/, '$3/$2 $4');
const texte = (html) => clean(html, 4000)
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
  .replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500);
const PRIO = { 0: 'normale', 1: 'normale', 2: 'haute', 3: 'urgente' };

const T_FIELDS = ['id', 'ticket_ref', 'name', 'tag_ids', 'partner_id', 'partner_phone', 'stage_id', 'priority', 'user_id', 'create_date', 'description'];
const L_FIELDS = ['id', 'name', 'partner_id', 'phone', 'stage_id', 'user_id', 'team_id', 'create_date', 'description'];

async function liste() {
  const src = await odoo('utm.source', 'search_read', { domain: [['name', '=', 'WhatsApp']], fields: ['id'], limit: 1 });
  const [tickets, leads] = await Promise.all([
    odoo('helpdesk.ticket', 'search_read', { domain: [], fields: T_FIELDS, order: 'create_date desc', limit: 10 }),
    src.length
      ? odoo('crm.lead', 'search_read', { domain: [['source_id', '=', src[0].id]], fields: L_FIELDS, order: 'create_date desc', limit: 10 })
      : [],
  ]);
  const rows = [
    ...tickets.map((t) => ({ date: t.create_date, ligne: `${t.ticket_ref} · ${jour(t.create_date)} · ${clean(t.name, 80)} · ${m2o(t.stage_id)}${t.priority === '3' ? ' · URGENT' : ''}${(t.tag_ids || []).includes(TAG_WHATSAPP) ? '' : ' · (site)'}` })),
    ...leads.map((l) => ({ date: l.create_date, ligne: `Opportunité ${l.id} · ${jour(l.create_date)} · ${clean(l.name, 80)} · ${m2o(l.stage_id)}` })),
  ].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 10);
  return { ok: true, fiches: rows.map((r) => r.ligne) };
}

async function voir(reference) {
  const ref = clean(reference, 40);
  const sav = ref.toUpperCase().match(/SAV-\d{4}-\d+/);
  if (sav) {
    const [t] = await odoo('helpdesk.ticket', 'search_read', { domain: [['ticket_ref', '=', sav[0]]], fields: T_FIELDS, limit: 1 });
    if (!t) return { ok: false, erreur: `Aucun ticket ${sav[0]}` };
    return { ok: true, fiche: {
      reference: t.ticket_ref, titre: t.name, client: m2o(t.partner_id), telephone: clean(t.partner_phone),
      etape: m2o(t.stage_id), priorite: PRIO[t.priority] || t.priority, responsable: m2o(t.user_id) || 'non assigné',
      creee_le: jour(t.create_date), details: texte(t.description),
    } };
  }
  const num = ref.match(/\d+/);
  if (!num) return { ok: false, erreur: 'Référence non reconnue. Exemple : SAV-2026-0003 ou Opportunité 123.' };
  const [l] = await odoo('crm.lead', 'search_read', { domain: [['id', '=', Number(num[0])]], fields: L_FIELDS, limit: 1 });
  if (!l) return { ok: false, erreur: `Aucune opportunité ${num[0]}` };
  return { ok: true, fiche: {
    reference: `Opportunité ${l.id}`, titre: l.name, client: m2o(l.partner_id), telephone: clean(l.phone),
    equipe: m2o(l.team_id), etape: m2o(l.stage_id), responsable: m2o(l.user_id) || 'non assigné',
    creee_le: jour(l.create_date), details: texte(l.description),
  } };
}

export default async (req) => {
  if (req.method !== 'POST') return new Response('Méthode refusée', { status: 405 });
  if (!process.env.AGENT_KEY || req.headers.get('x-ddd-key') !== process.env.AGENT_KEY) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) || {};
  try {
    if (body.action === 'liste') return Response.json(await liste());
    if (body.action === 'voir') return Response.json(await voir(body.reference));
    return Response.json({ ok: false, erreur: 'action = liste ou voir' }, { status: 400 });
  } catch (e) {
    console.error(e);
    return Response.json({ ok: false }, { status: 502 });
  }
};

export const config = { path: '/api/agent-fiches' };
