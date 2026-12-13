import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validate, ValidationError } from '../server/security/validate.js';
import { PathGuard } from '../server/security/paths.js';
import { computeNextRun } from '../server/core/task-manager.js';
import { toGeminiSchema, toGeminiContents } from '../server/providers/google.js';
import { sanitizeHistory } from '../server/core/jarvis.js';
import { tmpDir } from './helpers.js';

test('validate : types, bornes, champs inconnus', () => {
  const schema = { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 5 }, n: { type: 'integer', minimum: 1, maximum: 10 }, mode: { type: 'string', enum: ['a', 'b'] } } };
  assert.deepEqual(validate(schema, { name: 'abc', n: '3' }), { name: 'abc', n: 3 });
  assert.throws(() => validate(schema, {}), ValidationError);
  assert.throws(() => validate(schema, { name: 'abcdef' }), ValidationError);
  assert.throws(() => validate(schema, { name: 'a', n: 99 }), ValidationError);
  assert.throws(() => validate(schema, { name: 'a', mode: 'c' }), ValidationError);
  assert.throws(() => validate(schema, { name: 'a', extra: 1 }), ValidationError);
});

test('validate : refuse les caractères de contrôle dans les chaînes', () => {
  const schema = { type: 'object', properties: { s: { type: 'string' } } };
  assert.throws(() => validate(schema, { s: 'a\u0000b' }), ValidationError);
});

test('PathGuard : racines, traversée, liens et zones protégées', () => {
  const root = tmpDir('root-'); const outside = tmpDir('out-'); const data = path.join(root, 'secret-data');
  fs.mkdirSync(data); fs.writeFileSync(path.join(root, 'a.txt'), 'x'); fs.writeFileSync(path.join(outside, 'b.txt'), 'y');
  const g = new PathGuard(() => [root], [data]);
  assert.equal(g.resolve(path.join(root, 'a.txt')), fs.realpathSync(path.join(root, 'a.txt')));
  assert.throws(() => g.resolve(path.join(root, '..', path.basename(outside), 'b.txt')), /autoris|prot/i);
  assert.throws(() => g.resolve(outside), /autoris|prot/i);
  assert.throws(() => g.resolve(data), /prot/i);
  try { fs.symlinkSync(outside, path.join(root, 'lien')); assert.throws(() => g.resolve(path.join(root, 'lien', 'b.txt')), /autoris|prot/i); } catch (e) { if (e.code !== 'EPERM') throw e; }
});

test('computeNextRun', () => {
  const from = new Date(2026, 0, 5, 10, 0, 0).getTime(); // lundi
  assert.equal(computeNextRun({ type: 'manual' }, from), null);
  assert.equal(computeNextRun({ type: 'interval', minutes: 15 }, from), from + 15 * 60_000);
  assert.equal(new Date(computeNextRun({ type: 'daily', time: '08:00' }, from)).getDate(), 6);
  assert.equal(new Date(computeNextRun({ type: 'daily', time: '18:30' }, from)).getHours(), 18);
  const w = new Date(computeNextRun({ type: 'weekly', time: '09:00', days: [3] }, from));
  assert.equal(w.getDay(), 3);
  assert.equal(computeNextRun({ type: 'once', datetime: '2020-01-01T00:00' }, from), null);
});

test('Gemini : schéma nettoyé et contenus convertis', () => {
  const s = toGeminiSchema({ type: 'object', additionalProperties: false, properties: { a: { type: 'integer', minimum: 1, description: 'd' } } });
  assert.equal(s.additionalProperties, undefined);
  assert.equal(s.properties.a.type, 'integer');
  const c = toGeminiContents([
    { role: 'user', content: 'salut' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'f', arguments: { x: 1 } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'f', content: '{"ok":true}' },
  ]);
  assert.equal(c.contents[0].role, 'user');
  assert.ok(c.contents[1].parts[0].functionCall);
  assert.equal(c.contents[2].role, 'user');
  assert.ok(c.contents[2].parts[0].functionResponse);
});

test('sanitizeHistory : supprime les résultats d\'outils orphelins', () => {
  const out = sanitizeHistory([{ role: 'tool', tool_call_id: 'zz', name: 'f', content: '{}' }, { role: 'user', content: 'a' }]);
  assert.ok(!out.some((m) => m.role === 'tool'));
});

// ---- DEKU CORE / PERSONAL ----
import { DEKU_CORE_PROMPT } from '../server/core/deku-core.js';
import { renderPersonalPrompt, sanitizePersonal, DEFAULT_PERSONAL } from '../server/core/personal.js';

test('DEKU CORE est figé et contient l\'identité du créateur', () => {
  assert.ok(DEKU_CORE_PROMPT.includes('Deku225'));
  assert.ok(DEKU_CORE_PROMPT.includes('FIN DE DEKU CORE.'));
});

test('PERSONAL : rendu, valeurs par défaut et validation', () => {
  assert.match(renderPersonalPrompt(DEFAULT_PERSONAL), /Nom : \[À renseigner\]/);
  assert.match(renderPersonalPrompt({ ...DEFAULT_PERSONAL, name: 'Alec', style: 'Technique' }), /Style de réponse : Technique/);
  assert.throws(() => sanitizePersonal({ style: 'Autre' }));
  assert.throws(() => sanitizePersonal({ core: 'x' }));
  assert.throws(() => sanitizePersonal({ custom: 'a'.repeat(4001) }));
});
