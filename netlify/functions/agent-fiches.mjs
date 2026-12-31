// Fonction Netlify /api/agent-fiches : lecture des fiches pour l'équipe, depuis l'agent WhatsApp (Kapso).
// Lecture seule. 0 ligne de Python dans Odoo : tout passe par l'API JSON-2.
// Appelée uniquement par la fonction Kapso « ddd-equipe », après vérification que le numéro
// qui écrit est celui d'un membre de l'équipe. En-tête X-DDD-Key = AGENT_KEY.
//
// Corps : { "action": "liste" }                      → dernières fiches (tickets SAV + opportunités WhatsApp)
//         { "action": "liste", "pipeline": true }    → SAV en cours + pipeline CRM ouvert (profils « tout »)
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
const date = (s) => clean(s, 10).replace(/^(\d{4})-(\d{2})-(\d{2}).*/, '$3/$2');
const texte = (html) => clean(html, 4000)
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
  .replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500);
const PRIO = { 0: 'normale', 1: 'normale', 2: 'haute', 3: 'urgente' };

const T_FIELDS = ['id', 'ticket_ref', 'name', 'tag_ids', 'partner_id', 'partner_phone', 'stage_id', 'priority', 'user_id', 'create_date', 'description'];
const L_FIELDS = ['id', 'name', 'partner_id', 'phone', 'stage_id', 'user_id', 'team_id', 'create_date', 'description'];

const icone = (etape) => {
  const e = (etape || '').toLowerCase();
  if (/résolu|resolu|gagn|won/.test(e)) return '🟢';
  if (/annul|perdu|lost/.test(e)) return '⚪';
  if (/nouveau|new/.test(e)) return '🔴';
  return '🟡';
};
const ferme = (etape) => ['🟢', '⚪'].includes(icone(etape));
// « Croix LED – Pharmacie X (WhatsApp) » ou « Croix LED : panne » → « Croix LED »
const objet = (nom) => clean(nom, 120).split(/ [–-] | : /)[0].replace(/\s*\(WhatsApp\)$/, '');

const ticketBloc = (t) => {
  const etape = m2o(t.stage_id);
  const urgent = t.priority === '3' && !ferme(etape) ? ' · ⚠️ URGENT' : '';
  const site = (t.tag_ids || []).includes(TAG_WHATSAPP) ? '' : ' · (site)';
  return { date: t.create_date, ouvert: !ferme(etape), ligne: `${icone(etape)} *${t.ticket_ref}* · ${etape}${urgent}\n${m2o(t.partner_id) || 'Client ?'}\n${objet(t.name)} · ${date(t.create_date)}${site}` };
};
const EQUIPE_COURT = { 1: 'Pharmacies', 4: 'Agencement' };
const leadBloc = (l) => {
  const etape = m2o(l.stage_id);
  const eq = Array.isArray(l.team_id) ? (EQUIPE_COURT[l.team_id[0]] || l.team_id[1]) : '';
  return { date: l.create_date, ouvert: !ferme(etape), ligne: `🔵 *Opportunité ${l.id}* · ${etape}\n${m2o(l.partner_id) || 'Client ?'}\n${objet(l.name)}${eq ? ' · ' + eq : ''} · ${date(l.create_date)}` };
};
const tri = (a, b) => (a.ouvert !== b.ouvert ? (a.ouvert ? -1 : 1) : a.date < b.date ? 1 : -1);
const garder = (rows, max, place) => {
  const out = [];
  let n = 0;
  for (const r of rows) {
    if (out.length >= max || n + r.ligne.length + 2 > place) break;
    out.push(r.ligne);
    n += r.ligne.length + 2;
  }
  return out;
};

// pipeline = true (profils « tout ») : SAV ouverts + toutes les opportunités ouvertes du CRM.
// Sinon : tickets SAV + opportunités venues par WhatsApp (comportement d'origine).
async function liste(pipeline = false) {
  const tickets = await odoo('helpdesk.ticket', 'search_read', { domain: [], fields: T_FIELDS, order: 'create_date desc', limit: 15 });
  if (pipeline) {
    // Opportunités ouvertes : actives (les perdues sont archivées) et pas à l'étape gagnée.
    const leads = await odoo('crm.lead', 'search_read', {
      domain: [['type', '=', 'opportunity'], ['stage_id.is_won', '=', false]], fields: L_FIELDS, order: 'create_date desc', limit: 15,
    });
    // Les plus avancées d'abord (devis envoyé, acompte…), puis les plus récentes.
    const etapes = await odoo('crm.stage', 'search_read', { domain: [], fields: ['id', 'sequence'] });
    const seq = Object.fromEntries(etapes.map((e) => [e.id, e.sequence]));
    leads.sort((a, b) => (seq[b.stage_id[0]] || 0) - (seq[a.stage_id[0]] || 0) || (a.create_date < b.create_date ? 1 : -1));
    const sav = garder(tickets.map(ticketBloc).filter((r) => r.ouvert).sort(tri), 4, 360);
    const crm = garder(leads.map(leadBloc), 6, 560);
    const parties = [
      `*SAV en cours* (${tickets.map(ticketBloc).filter((r) => r.ouvert).length})\n\n${sav.join('\n\n') || 'Aucun.'}`,
      `*Pipeline CRM* (${leads.length})\n\n${crm.join('\n\n') || 'Aucune opportunité ouverte.'}${leads.length > crm.length ? `\n\n+ ${leads.length - crm.length} autres : « Voir une fiche » avec le numéro.` : ''}`,
    ];
    return { ok: true, fiches: [...sav, ...crm], texte: parties.join('\n\n') };
  }
  const src = await odoo('utm.source', 'search_read', { domain: [['name', '=', 'WhatsApp']], fields: ['id'], limit: 1 });
  const leads = src.length
    ? await odoo('crm.lead', 'search_read', { domain: [['source_id', '=', src[0].id]], fields: L_FIELDS, order: 'create_date desc', limit: 10 })
    : [];
  const blocs = garder([...tickets.map(ticketBloc), ...leads.map(leadBloc)].sort(tri), 8, 850);
  return { ok: true, fiches: blocs, texte: `*Dernières fiches*\n\n${blocs.join('\n\n')}` };
}

async function voir(reference) {
  const ref = clean(reference, 40);
  const sav = ref.toUpperCase().match(/SAV-\d{4}-\d+/);
  if (sav) {
    const [t] = await odoo('helpdesk.ticket', 'search_read', { domain: [['ticket_ref', '=', sav[0]]], fields: T_FIELDS, limit: 1 });
    if (!t) return { ok: false, erreur: `Aucun ticket ${sav[0]}` };
    const etape = m2o(t.stage_id);
    const texteT = [`${icone(etape)} *${t.ticket_ref}* · ${etape}${t.priority === '3' && !ferme(etape) ? ' · ⚠️ URGENT' : ''}`,
      `👤 ${m2o(t.partner_id) || 'Client ?'}${clean(t.partner_phone) ? ' · ' + clean(t.partner_phone) : ''}`,
      `🔧 ${clean(t.name, 120)}`, `🧑‍🔧 ${m2o(t.user_id) || 'non assigné'} · ${jour(t.create_date)}${(t.tag_ids || []).includes(TAG_WHATSAPP) ? '' : ' · (site)'}`,
      texte(t.description) ? `\n${texte(t.description).slice(0, 500)}` : ''].join('\n').trim();
    return { ok: true, texte: texteT, fiche: {
      reference: t.ticket_ref, titre: t.name, client: m2o(t.partner_id), telephone: clean(t.partner_phone),
      etape: m2o(t.stage_id), priorite: PRIO[t.priority] || t.priority, responsable: m2o(t.user_id) || 'non assigné',
      creee_le: jour(t.create_date), details: texte(t.description),
    } };
  }
  const num = ref.match(/\d+/);
  if (!num) return { ok: false, erreur: 'Référence non reconnue. Exemple : SAV-2026-0003 ou Opportunité 123.' };
  const [l] = await odoo('crm.lead', 'search_read', { domain: [['id', '=', Number(num[0])]], fields: L_FIELDS, limit: 1 });
  if (!l) return { ok: false, erreur: `Aucune opportunité ${num[0]}` };
  const texteL = [`🔵 *Opportunité ${l.id}* · ${m2o(l.stage_id)}`,
    `👤 ${m2o(l.partner_id) || 'Client ?'}${clean(l.phone) ? ' · ' + clean(l.phone) : ''}`,
    `📋 ${clean(l.name, 120)}`, `🧑‍💼 ${m2o(l.user_id) || 'non assigné'} · ${m2o(l.team_id)} · ${jour(l.create_date)}`,
    texte(l.description) ? `\n${texte(l.description).slice(0, 500)}` : ''].join('\n').trim();
  return { ok: true, texte: texteL, fiche: {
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
    if (body.action === 'liste') return Response.json(await liste(body.pipeline === true));
    if (body.action === 'voir') return Response.json(await voir(body.reference));
    return Response.json({ ok: false, erreur: 'action = liste ou voir' }, { status: 400 });
  } catch (e) {
    console.error(e);
    return Response.json({ ok: false }, { status: 502 });
  }
};

export const config = { path: '/api/agent-fiches' };
