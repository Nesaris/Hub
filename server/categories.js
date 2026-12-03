// Les rubriques des extensions : le catalogue et « Mes services » s'y rangent.
// Un manifeste peut nommer la sienne (champ category) ; sinon elle se déduit
// de ce que l'extension fournit, puis des extensions connues de la suite.
export const CATEGORIES = [
  { id: 'reseau', nom: 'Réseau' },
  { id: 'securite', nom: 'Sécurité' },
  { id: 'ia', nom: 'IA' },
  { id: 'machines', nom: 'Machines' },
  { id: 'messagerie', nom: 'Messagerie' },
  { id: 'divers', nom: 'Divers' },
];

const PAR_CAPACITE = [
  [/^security\./, 'securite'],
  [/^(llm|models|memory|voice)\./, 'ia'],
  [/^(network|edge)\./, 'reseau'],
  [/^(fleet|virt|containers)\./, 'machines'],
  [/^(mail|tickets|chat)\./, 'messagerie'],
];
// Celles dont les capacités ne disent rien (ou pas assez).
const PAR_ID = { muxai: 'ia', dialekt: 'ia', codvault: 'securite', 'docker-control': 'machines' };

export function categorieDe(m = {}) {
  if (CATEGORIES.some(c => c.id === m.category)) return m.category;
  if (PAR_ID[m.id]) return PAR_ID[m.id];
  for (const cap of m.capabilities?.provides || []) for (const [motif, cat] of PAR_CAPACITE) if (motif.test(cap)) return cat;
  return 'divers';
}
