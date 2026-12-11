// Captures d'écran : enregistrées dans Images\DekuJarvis, visibles depuis le téléphone,
// et transmissibles au modèle s'il est multimodal (analyse de l'écran).
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { getAgents } from '../platform/agent.js';

export function screenshotDir() {
  return path.join(os.homedir(), 'Pictures', 'DekuJarvis');
}

export async function takeScreenshot({ monitor = 0, maxWidth = 1920, quality = 82, save = true } = {}) {
  const frame = await getAgents().capture.send('capture', { monitor, maxWidth, quality }, 15_000);
  const buf = Buffer.from(frame.jpeg, 'base64');
  let file = null;
  if (save) {
    const dir = screenshotDir();
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    file = path.join(dir, `capture-${stamp}.jpg`);
    await fs.writeFile(file, buf);
  }
  return { file, buffer: buf, width: frame.width, height: frame.height, screenWidth: frame.screenWidth, screenHeight: frame.screenHeight };
}

export function register(registry) {
  registry.register({
    name: 'take_screenshot',
    title: 'Capture d\'écran',
    description: 'Prendre une capture de l\'écran du PC (enregistrée dans Images\\DekuJarvis). Si analyze=true, l\'image est transmise pour que tu puisses décrire ce qui est affiché.',
    permission: 'remote',
    parameters: {
      type: 'object',
      properties: { monitor: { type: 'integer', minimum: 0, maximum: 8, default: 0 }, analyze: { type: 'boolean', default: false } },
      additionalProperties: false,
    },
    risk: 'read',
    handler: async ({ monitor, analyze }) => {
      const shot = await takeScreenshot({ monitor });
      const result = { ok: true, file: shot.file, width: shot.width, height: shot.height };
      // Miniature pour l'interface + image pour l'analyse multimodale
      const small = await getAgents().capture.send('capture', { monitor, maxWidth: 1024, quality: 70 }, 15_000);
      result._image = { mime: 'image/jpeg', base64: small.jpeg, forModel: Boolean(analyze) };
      return result;
    },
  });
}
