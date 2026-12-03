// Le labo : des maquettes HTML posées dans <données>/labo, pour essayer une
// piste de design sur le Hub lui-même. Rien n'en est livré avec le Hub : le
// dossier vit avec les données de l'installation. Chaque maquette est servie
// à part, dans un bac à sable (CSP sandbox) : origine opaque, sans accès aux
// témoins ni à l'API du Hub, sans aucune ressource extérieure.
import fs from 'node:fs';
import path from 'node:path';

const NOM = /^[a-z0-9][a-z0-9-]{0,60}$/;
const TAILLE_MAX = 4 * 1024 * 1024;
const ENTITES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };
const texte = s => String(s || '').replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, e) => ENTITES[e]).trim();

export const CSP_LABO = ["default-src 'none'", "style-src 'unsafe-inline'", "script-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data:',
  'media-src data: blob:', "worker-src blob:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", 'sandbox allow-scripts'].join('; ');

export class Labo {
  constructor(dossier) { this.dossier = dossier; }

  fichier(nom) {
    if (!NOM.test(String(nom))) return null;
    const p = path.join(this.dossier, `${nom}.html`);
    try {
      const st = fs.lstatSync(p);
      return st.isFile() && st.size <= TAILLE_MAX ? { p, st } : null;
    } catch { return null; }
  }

  liste() {
    let noms = [];
    try { noms = fs.readdirSync(this.dossier); } catch { return []; }
    return noms.filter(n => n.endsWith('.html')).map(n => {
      const f = this.fichier(n.slice(0, -5));
      if (!f) return null;
      const debut = fs.readFileSync(f.p, 'utf8').slice(0, 8000);
      return {
        nom: n.slice(0, -5),
        titre: texte(/<title>([^<]{1,120})<\/title>/i.exec(debut)?.[1]) || n.slice(0, -5),
        description: texte(/<meta\s+name=["']description["']\s+content=["']([^"']{1,400})["']/i.exec(debut)?.[1]),
        modifie: Math.round(f.st.mtimeMs),
        octets: f.st.size,
      };
    }).filter(Boolean).sort((a, b) => b.modifie - a.modifie);
  }

  lire(nom) {
    const f = this.fichier(nom);
    return f ? fs.readFileSync(f.p) : null;
  }
}
