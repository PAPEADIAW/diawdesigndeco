// Génère sitemap.xml : une adresse par page à référencer + une par album de pharmacie (data/realisations.json).
// Lancé par Netlify à chaque publication (netlify.toml, [build] command), donc à jour dès qu'un album est
// ajouté depuis /admin. À la main : node scripts/build-sitemap.mjs
// Aucune balise <lastmod> : une date automatique à chaque publication ne signalerait pas un vrai changement.
import { readFileSync, writeFileSync } from 'node:fs';

const SITE = 'https://diawdesigndeco.com';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

try {
  const pages = ['/', '/modeles.html', '/mobilier-pharmacie.html'];
  const data = JSON.parse(readFileSync(new URL('../data/realisations.json', import.meta.url), 'utf8'));
  const albums = (data.realisations || [])
    .filter((r) => r && r.slug && Array.isArray(r.photos) && r.photos.length)
    .map((r) => `/realisation.html?ref=${encodeURIComponent(r.slug)}`);
  const urls = [...pages, ...albums];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`
    + urls.map((u) => `  <url><loc>${esc(SITE + u)}</loc></url>`).join('\n') + '\n</urlset>\n';
  writeFileSync(new URL('../sitemap.xml', import.meta.url), xml);
  console.log(`sitemap.xml : ${urls.length} adresses (${albums.length} albums)`);
} catch (e) {
  // Ne jamais bloquer la publication du site : on garde le sitemap.xml déjà présent.
  console.warn('sitemap.xml non régénéré :', e.message);
}
