// Outils permettant à Jarvis de lire et modifier les PERSONAL INSTRUCTIONS (jamais DEKU CORE).
import { PERSONAL_FIELDS, sanitizePersonal } from '../core/personal.js';

export function register(registry, { settings }) {
  const props = Object.fromEntries(Object.entries(PERSONAL_FIELDS).map(([k, f]) => [k, {
    type: 'string', maxLength: f.max, description: f.label + (f.enum ? ` (${f.enum.join(' / ')})` : ''), ...(f.multiline ? { allowControl: true } : {}),
  }]));

  registry.register({
    name: 'get_personal_prompt',
    title: 'Lire les instructions personnelles',
    description: 'Lire les préférences personnelles de l\'utilisateur (PERSONAL INSTRUCTIONS). DEKU CORE n\'est pas modifiable ni consultable ici.',
    permission: 'chat',
    risk: 'read',
    handler: async () => ({ ok: true, personal: settings.get('personal') }),
  });

  registry.register({
    name: 'update_personal_prompt',
    title: 'Modifier les instructions personnelles',
    description: 'Modifier les préférences personnelles de l\'utilisateur (nom, langue, profession, style, longueur, outils, instructions libres…). Ne renseigner que les champs à changer. Pour `custom`, `custom_mode` vaut "append" (ajouter à la suite, par défaut) ou "replace". Impossible de modifier DEKU CORE.',
    permission: 'chat',
    parameters: { type: 'object', properties: { ...props, custom_mode: { type: 'string', enum: ['append', 'replace'], default: 'append' } }, additionalProperties: false },
    risk: 'sensitive', // change durablement le comportement de Jarvis : validation explicite
    summary: (a) => `Modifier mes instructions personnelles : ${Object.keys(a).filter((k) => k !== 'custom_mode' && a[k] !== undefined).map((k) => PERSONAL_FIELDS[k]?.label || k).join(', ')}`,
    handler: async ({ custom_mode, ...fields }) => {
      const patch = sanitizePersonal(fields);
      if (!Object.keys(patch).length) throw new Error('Aucun champ à modifier');
      if (patch.custom !== undefined && custom_mode !== 'replace') {
        const cur = settings.get('personal').custom;
        patch.custom = sanitizePersonal({ custom: [cur, patch.custom].filter(Boolean).join('\n') }).custom;
      }
      return { ok: true, personal: settings.update('personal', patch) };
    },
  });
}
