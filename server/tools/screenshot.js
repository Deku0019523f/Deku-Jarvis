// Captures d'écran : enregistrées dans Images\DekuJarvis (sur demande confirmée uniquement),
// avec masquage des fenêtres sensibles ; transmises au modèle de conversation seulement si
// l'utilisateur l'a autorisé (confirmation) et si celui-ci est multimodal.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export function screenshotDir() {
  return path.join(os.homedir(), 'Pictures', 'DekuJarvis');
}

export function register(registry, { vision }) {
  registry.register({
    name: 'take_screenshot',
    title: 'Capture d\'écran',
    description: 'Prendre une capture de l\'écran du PC et l\'ENREGISTRER dans Images\\DekuJarvis (l\'utilisateur confirme). Si analyze=true, l\'image est aussi transmise au modèle de conversation pour décrire l\'écran ; pour simplement regarder l\'écran sans enregistrer, préfère vision_look.',
    permission: 'remote',
    parameters: {
      type: 'object',
      properties: { monitor: { type: 'integer', minimum: 0, maximum: 8, default: 0 }, analyze: { type: 'boolean', default: false } },
      additionalProperties: false,
    },
    risk: 'sensitive',
    summary: (a) => `Enregistrer une capture d'écran dans Images\\DekuJarvis${a.analyze ? ' et l\'envoyer au fournisseur IA pour analyse' : ''}`,
    handler: async ({ monitor, analyze }) => {
      const hi = await vision.capture({ monitor, maxWidth: 1920, quality: 82 });
      const dir = screenshotDir();
      await fs.mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = path.join(dir, `capture-${stamp}.jpg`);
      await fs.writeFile(file, hi.buffer);
      const result = { ok: true, file, width: hi.width, height: hi.height, masked_windows: hi.maskedTitles.length };
      const small = await vision.capture({ monitor, maxWidth: 1024, quality: 70 });
      result._image = { mime: 'image/jpeg', base64: small.base64, forModel: Boolean(analyze) };
      return result;
    },
  });
}
