// Fonction Netlify /api/agent-odoo : reçoit la demande confirmée par l'agent WhatsApp (Kapso)
// et crée dans Odoo un ticket SAV ou une opportunité CRM. Aucun prix n'est géré ici.
// 0 ligne de Python dans Odoo : tout passe par l'API JSON-2.
//
// Variables Netlify : ODOO_URL, ODOO_API_KEY, ODOO_TEAM_ID (déjà présentes) + AGENT_KEY (nouvelle,
// même valeur que la variable d'environnement DDD_AGENT_KEY du projet Kapso).
//
// Appelée par le nœud webhook Kapso, en-tête X-DDD-Key = AGENT_KEY, corps :
// { "telephone": "+221…", "conversation_id": "…",
//   "demande": { parcours, nom, societe, ville_quartier, equipements[], pannes[], besoin_ou_type,
//                description, urgence, dimensions, localisation, medias, disponibilites_visite, resume },
//   "equipements_pannes": [ { equipement, panne } ],
//   "saisi_par": "Ibrahima Sane" }   ← seulement quand un membre de l'équipe saisit la fiche à la place du client
// "demande" et "equipements_pannes" peuvent arriver en objet ou en texte JSON.
// Quand saisi_par est présent, "telephone" est celui du client et peut manquer.
// Réponse : { ok: true, type: "sav" | "opportunite", id, reference: "SAV-2026-0001" | "Opportunité 123" }

// Identifiants vérifiés sur la base réelle le 21/12/2026.
const HELPDESK_TAG = { whatsapp: 8, croix: 1, enseigne: 2, autre: 6 };
const CRM_TAG = { croix: 1, enseigne: 2, totem: 3, amenagement: 4, exterieur: 5 };
const CRM_TEAM = { pharmacie: 1, agencement: 4 };

async function odoo(model, method, body) {
  const r = await fetch(`${process.env.ODOO_URL}/json/2/${model}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ODOO_API_KEY}` },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Odoo ${model}.${method} ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

const parse = (v, fallback) => {
  if (v && typeof v === 'object') return v;
  try { const o = JSON.parse(String(v || '')); return o && typeof o === 'object' ? o : fallback; } catch { return fallback; }
};
const clean = (s, n = 500) => (s === undefined || s === null ? '' : String(s)).trim().slice(0, n);
const esc = (s) => clean(s, 4000).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br/>');
const norm = (s) => clean(s, 200).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const phoneE164 = (s) => {
  let d = clean(s, 40).replace(/[^\d+]/g, '');
  if (/^00\d/.test(d)) d = `+${d.slice(2)}`;
  if (/^[37]\d{8}$/.test(d)) d = `221${d}`; // numéro sénégalais tapé sans indicatif (77…, 76…, 78…, 33…)
  return d && !d.startsWith('+') ? `+${d}` : d;
};

function gps(loc) {
  const o = parse(loc, null);
  if (o && o.latitude !== undefined && o.longitude !== undefined) {
    const q = `${Number(o.latitude).toFixed(6)},${Number(o.longitude).toFixed(6)}`;
    return { text: q, url: `https://maps.google.com/?q=${q}` };
  }
  const t = clean(loc, 200);
  return t && !/non fourni/i.test(t) ? { text: t, url: '' } : null;
}

function liste(d, ep) {
  if (Array.isArray(ep) && ep.length) return ep.map((x) => ({ equipement: clean(x.equipement, 80), panne: clean(x.panne, 200) }));
  const eq = [].concat(d.equipements || []), pa = [].concat(d.pannes || []);
  return eq.map((e, i) => ({ equipement: clean(e, 80), panne: clean(pa[i], 200) }));
}

function description(d, tel, items, conv, saisiPar) {
  const g = gps(d.localisation);
  const rows = [
    ['Nom', d.nom], ['Établissement', d.societe], [saisiPar ? 'Téléphone du client' : 'Téléphone WhatsApp', tel],
    ['Ville / quartier', /non fourni/i.test(clean(d.ville_quartier)) ? '' : d.ville_quartier],
    ['Besoin', d.besoin_ou_type], ['Dimensions', /non fourni/i.test(clean(d.dimensions)) ? '' : d.dimensions],
    ['Urgent', d.urgence === true || d.urgence === 'true' ? 'OUI' : ''],
    ['Visite souhaitée', d.disponibilites_visite], ['Photos / vidéos', d.medias],
    ['Résumé', d.resume], ['Détails', d.description],
  ].filter(([, v]) => clean(v)).map(([k, v]) => `<b>${k} :</b> ${esc(v)}`);
  if (g) rows.push(`<b>Position :</b> ${g.url ? `<a href="${g.url}">${esc(g.text)} (ouvrir la carte)</a>` : esc(g.text)}`);
  const eq = items.length ? `<p><b>Équipements :</b><br/>${items.map((x) => `• ${esc(x.equipement)} : ${esc(x.panne || 'panne non précisée')}`).join('<br/>')}</p>` : '';
  const kapso = conv ? `<p><i>Conversation Kapso : ${esc(conv)} (photos et messages complets dans la boîte de réception Kapso).</i></p>` : '';
  const origine = saisiPar
    ? `<p><b>Fiche saisie par l'équipe : ${esc(saisiPar)}</b> (via l'assistant WhatsApp).</p>`
    : `<p><b>Écrit par le client lui-même</b> sur WhatsApp (reçu par l'assistant).</p>`;
  return `${origine}<p>${rows.join('<br/>')}</p>${eq}${kapso}`;
}

async function partner(d, tel) {
  if (!tel) {
    const [id] = await odoo('res.partner', 'create', { vals_list: [{
      name: clean(d.societe || d.nom || 'Client WhatsApp', 120), is_company: Boolean(clean(d.societe)),
      comment: 'Créé par l\'assistant WhatsApp (fiche saisie par l\'équipe, sans téléphone)',
    }] });
    return id;
  }
  const found = await odoo('res.partner', 'search_read', {
    domain: ['|', ['phone_sanitized', '=', tel], ['phone', '=', tel]], fields: ['id'], limit: 1,
  });
  if (found.length) return found[0].id;
  const [id] = await odoo('res.partner', 'create', { vals_list: [{
    name: clean(d.societe || d.nom || tel, 120), phone: tel,
    is_company: Boolean(clean(d.societe)),
    comment: clean(d.nom) && clean(d.societe) ? `Contact : ${esc(d.nom)} (créé par l'assistant WhatsApp)` : 'Créé par l\'assistant WhatsApp',
  }] });
  return id;
}

function savTags(items) {
  const ids = new Set([HELPDESK_TAG.whatsapp]);
  for (const { equipement } of items) {
    const e = norm(equipement);
    if (e.includes('croix')) ids.add(HELPDESK_TAG.croix);
    else if (e.includes('enseigne')) ids.add(HELPDESK_TAG.enseigne);
    else ids.add(HELPDESK_TAG.autre);
  }
  return [...ids];
}

function lead(d) {
  const p = norm(d.parcours), b = norm(d.besoin_ou_type);
  if (p === 'croix') return { team: CRM_TEAM.pharmacie, tag: CRM_TAG.croix, label: 'Croix de pharmacie' };
  if (p === 'totem' || (p === 'enseigne' && b.includes('totem'))) return { team: CRM_TEAM.pharmacie, tag: CRM_TAG.totem, label: 'Totem' };
  if (p === 'enseigne') return { team: CRM_TEAM.pharmacie, tag: CRM_TAG.enseigne, label: 'Enseigne' };
  if (p === 'amenagement') {
    const ext = b.includes('exterieur') || b.includes('terrasse') || b.includes('facade');
    return { team: CRM_TEAM.agencement, tag: ext ? CRM_TAG.exterieur : CRM_TAG.amenagement, label: 'Aménagement' };
  }
  return { team: CRM_TEAM.agencement, tag: null, label: 'Demande' };
}

export default async (req) => {
  if (req.method !== 'POST') return new Response('Méthode refusée', { status: 405 });
  if (!process.env.AGENT_KEY || req.headers.get('x-ddd-key') !== process.env.AGENT_KEY) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) || {};
  const d = parse(body.demande, {});
  const tel = phoneE164(body.telephone);
  const saisiPar = clean(body.saisi_par, 80);
  if ((!tel && !saisiPar) || !clean(d.parcours)) {
    return Response.json({ ok: false, error: 'telephone et demande.parcours obligatoires' }, { status: 400 });
  }
  const items = liste(d, parse(body.equipements_pannes, []));
  try {
    const partnerId = await partner(d, tel);
    const desc = description(d, tel, items, clean(body.conversation_id, 80), saisiPar);
    if (norm(d.parcours) === 'sav') {
      const what = items.map((x) => x.equipement).filter(Boolean).join(' + ') || 'Équipement';
      const [id] = await odoo('helpdesk.ticket', 'create', { vals_list: [{
        name: clean(`${what} – ${d.societe || d.nom || tel} (WhatsApp)`, 200),
        team_id: Number(process.env.ODOO_TEAM_ID || 1),
        partner_id: partnerId, partner_phone: tel || false,
        priority: d.urgence === true || d.urgence === 'true' ? '3' : '1',
        tag_ids: [[6, 0, savTags(items)]],
        description: desc,
      }] });
      const [t] = await odoo('helpdesk.ticket', 'read', { ids: [id], fields: ['ticket_ref'] });
      return Response.json({ ok: true, type: 'sav', id, reference: t.ticket_ref || `Ticket ${id}` });
    }
    const L = lead(d);
    const src = await odoo('utm.source', 'search_read', { domain: [['name', '=', 'WhatsApp']], fields: ['id'], limit: 1 });
    const [id] = await odoo('crm.lead', 'create', { vals_list: [{
      name: clean(`${L.label} – ${d.societe || d.nom || tel} (WhatsApp)`, 200),
      type: 'opportunity', team_id: L.team, partner_id: partnerId,
      contact_name: clean(d.nom, 120), phone: tel || false,
      tag_ids: [[6, 0, L.tag ? [L.tag] : []]],
      source_id: src.length ? src[0].id : false,
      description: desc,
    }] });
    return Response.json({ ok: true, type: 'opportunite', id, reference: `Opportunité ${id}` });
  } catch (e) {
    console.error(e);
    return Response.json({ ok: false }, { status: 502 });
  }
};

export const config = { path: '/api/agent-odoo' };
