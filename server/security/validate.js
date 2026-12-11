// Validateur JSON Schema (sous-ensemble) utilisé pour les paramètres des outils
// et des routes. Rejette tout champ inconnu quand additionalProperties === false.

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

function check(schema, value, at, out) {
  if (value === undefined || value === null) {
    if (schema.nullable && value === null) return value;
    return value;
  }
  const t = schema.type;
  if (t === 'string') {
    if (typeof value !== 'string') throw new ValidationError(`${at} doit être une chaîne`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) throw new ValidationError(`${at} est trop long (max ${schema.maxLength})`);
    if (schema.minLength !== undefined && value.length < schema.minLength) throw new ValidationError(`${at} est trop court`);
    if (!schema.allowControl && CONTROL_CHARS.test(value)) throw new ValidationError(`${at} contient des caractères interdits`);
    if (schema.enum && !schema.enum.includes(value)) throw new ValidationError(`${at} doit être l'une des valeurs : ${schema.enum.join(', ')}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) throw new ValidationError(`${at} a un format invalide`);
    return value;
  }
  if (t === 'integer' || t === 'number') {
    let v = value;
    if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) v = Number(v);
    if (typeof v !== 'number' || Number.isNaN(v)) throw new ValidationError(`${at} doit être un nombre`);
    if (t === 'integer' && !Number.isInteger(v)) throw new ValidationError(`${at} doit être un entier`);
    if (schema.minimum !== undefined && v < schema.minimum) throw new ValidationError(`${at} doit être ≥ ${schema.minimum}`);
    if (schema.maximum !== undefined && v > schema.maximum) throw new ValidationError(`${at} doit être ≤ ${schema.maximum}`);
    return v;
  }
  if (t === 'boolean') {
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (typeof value !== 'boolean') throw new ValidationError(`${at} doit être un booléen`);
    return value;
  }
  if (t === 'array') {
    if (!Array.isArray(value)) throw new ValidationError(`${at} doit être une liste`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) throw new ValidationError(`${at} contient trop d'éléments`);
    return value.map((v, i) => check(schema.items || {}, v, `${at}[${i}]`, out));
  }
  if (t === 'object') {
    if (typeof value !== 'object' || Array.isArray(value)) throw new ValidationError(`${at} doit être un objet`);
    const props = schema.properties || {};
    const result = {};
    for (const req of schema.required || []) {
      if (value[req] === undefined || value[req] === null || value[req] === '') throw new ValidationError(`Paramètre requis manquant : ${at === '$' ? req : `${at}.${req}`}`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) {
        const r = check(props[k], v, at === '$' ? k : `${at}.${k}`, out);
        if (r !== undefined) result[k] = r;
      } else if (schema.additionalProperties === false) {
        throw new ValidationError(`Paramètre inconnu : ${k}`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        result[k] = check(schema.additionalProperties, v, `${at}.${k}`, out);
      } else {
        result[k] = v;
      }
    }
    for (const [k, p] of Object.entries(props)) {
      if (result[k] === undefined && p.default !== undefined) result[k] = p.default;
    }
    return result;
  }
  return value;
}

export function validate(schema, value) {
  return check(schema, value ?? {}, '$');
}

/** Fabrique un middleware Express qui valide req.body (ou req.query). */
export function body(schema) {
  return (req, _res, next) => {
    try {
      req.valid = validate(schema, req.body ?? {});
      next();
    } catch (e) { next(e); }
  };
}
