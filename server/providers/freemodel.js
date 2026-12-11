// FreeModel : API compatible OpenAI (https://freemodel.in/v1, authentification Bearer).
// Le tool calling dépend du modèle : en cas de refus des outils, le cerveau relance sans outils.
import { OpenAICompatibleProvider } from './openai-compatible.js';

export class FreeModelProvider extends OpenAICompatibleProvider {
  constructor({ getConfig, getKey }) {
    super({ id: 'freemodel', label: 'FreeModel', getConfig, getKey });
  }
}
