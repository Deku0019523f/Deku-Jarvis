// Lancement du serveur sans Electron : `npm run server`
import { createJarvisServer } from './app.js';

const server = await createJarvisServer({ adminToken: process.env.JARVIS_ADMIN_TOKEN });
const info = await server.start();
console.log('\n  DEKU JARVIS est prêt.');
console.log(`  Console PC (ce poste uniquement) : ${info.localUrl}/#/login?admin=${server.adminToken}`);
if (info.pairBaseUrl) console.log(`  Appairage téléphone : ouvrez la console puis « Appairer un téléphone ».`);
console.log('');

const shutdown = async () => {
  await server.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
