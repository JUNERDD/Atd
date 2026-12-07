import { rustString, snake, variantName } from './rust-syntax.mjs';

const coding = 'crate::bridge::constraints';
const wire = 'crate::bridge::generated';
const unknown = 'serde_json::Value';
const derive = '#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]';
const closedObject = { type: 'object', properties: {}, additionalProperties: false };

const keywords = {
  string: ['type', 'const', 'minLength', 'maxLength', 'pattern', 'format'],
  number: ['type', 'minimum', 'maximum'],
  integer: ['type', 'minimum', 'maximum'],
  boolean: ['type', 'const'],
  null: ['type'],
  array: ['type', 'items', 'minItems', 'maxItems', 'uniqueItems'],
  object: ['type', 'properties', 'required', 'patternProperties', 'additionalProperties'],
};

function signature(node) {
  if (Array.isArray(node)) return `[${node.map(signature).join(',')}]`;
  if (node === null || typeof node !== 'object') return JSON.stringify(node);
  return `{${Object.keys(node)
    .filter((key) => key !== '$id' && key !== '$defs')
    .sort()
    .map((key) => `${JSON.stringify(key)}:${signature(node[key])}`)
    .join(',')}}`;
}

export function assertShape(node, name, keys) {
  for (const key of Object.keys(node)) {
    if (key === '$id' || key === '$defs') continue;
    if (!keys.includes(key)) throw new Error(`${name}: unsupported schema keyword "${key}"`);
  }
}

function primitive(node) {
  if (Object.keys(node).length === 0) return unknown;
  if (signature(node) === signature(closedObject)) return `${wire}::NativeEmpty`;
  switch (node.type) {
    case 'boolean':
      return node.const === undefined ? 'bool' : `${wire}::ConstBool<${node.const}>`;
    case 'null':
      return '()';
    case 'integer':
      if (node.minimum === undefined && node.maximum === undefined) return `${wire}::Integer`;
      break;
    case 'number':
      if (node.minimum === undefined && node.maximum === undefined) return 'f64';
      break;
    case 'string':
      if (Object.keys(node).length === 1) return 'String';
      break;
  }
  return null;
}

const stringLiteral = (node) => node.type === 'string' && typeof node.const === 'string';

function nullableType(node) {
  const variants = node.anyOf;
  if (variants?.length !== 2 || !variants.some((variant) => variant.type === 'null')) return;
  return variants.find((variant) => variant.type !== 'null');
}

function taggedCases(variants) {
  const first = variants[0].properties;
  if (!first) return null;
  for (const key of Object.keys(first)) {
    const values = variants.map((variant) => variant.properties?.[key]?.const);
    if (
      values.every((value) => typeof value === 'string' || typeof value === 'boolean') &&
      new Set(values).size === values.length
    ) {
      return values.map(String);
    }
  }
  return null;
}

/** Rewrite ECMAScript's ASCII character classes to their Rust Unicode-regex equivalents. */
function regexPattern(pattern) {
  const whitespace = String.raw`[\x09-\x0d\x20\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]`;
  return pattern.replace(/\\[sSdDwW]|\\./g, (escape) => {
    const positive = { '\\s': whitespace, '\\d': '[0-9]', '\\w': '[A-Za-z0-9_]' }[
      escape.toLowerCase()
    ];
    if (!positive) return escape;
    return escape === escape.toLowerCase() ? positive : `[^${positive.slice(1)}`;
  });
}

function checkPattern(pattern, value, method) {
  // Compiling a JS regex here makes unsupported or malformed future inputs fail codegen early.
  new RegExp(pattern);
  return [
    'static REGEX: std::sync::OnceLock<Option<regex::Regex>> = std::sync::OnceLock::new();',
    `${coding}::${method}(${value}, ${rustString(regexPattern(pattern))}, &REGEX)?;`,
  ];
}

function size(node, minimum, maximum, value) {
  if (node[minimum] === undefined && node[maximum] === undefined) return [];
  const min = node[minimum] ?? 0;
  const max = node[maximum] ?? 'usize::MAX';
  return [`${coding}::length(${value}, ${min}, ${max})?;`];
}

function constrained(name, type, checks, hashable) {
  const traits = hashable ? ', Eq, Hash' : '';
  return [
    `#[derive(Debug, Clone, PartialEq${traits}, serde::Serialize, serde::Deserialize)]`,
    `#[serde(try_from = ${rustString(type)})]`,
    `pub struct ${name}(pub ${type});`,
    '',
    `impl TryFrom<${type}> for ${name} {`,
    "type Error = &'static str;",
    `fn try_from(value: ${type}) -> Result<Self, Self::Error> {`,
    ...checks,
    'Ok(Self(value))',
    '}',
    '}',
  ].join('\n');
}

function stringEnum(name, variants) {
  const names = variants.map((variant) => variantName(variant.const));
  if (new Set(names).size !== names.length) throw new Error(`${name}: enum variants collide`);
  return [
    '#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]',
    `pub enum ${name} {`,
    ...variants.flatMap((variant, index) => [
      `#[serde(rename = ${rustString(variant.const)})]`,
      `${names[index]},`,
    ]),
    '}',
  ].join('\n');
}

function object(name, node, typeOf) {
  const fields = [];
  const used = new Set();
  if (node.additionalProperties !== false) throw new Error(`${name}: expected a closed object`);
  for (const [key, schema] of Object.entries(node.properties)) {
    const identifier = snake(key);
    if (used.has(identifier)) throw new Error(`${name}: fields collide at ${identifier}`);
    used.add(identifier);
    if (identifier !== key) fields.push(`#[serde(rename = ${rustString(key)})]`);
    const required = node.required?.includes(key) ?? false;
    const type = typeOf(schema, `${name}${variantName(key)}`);
    if (!required && nullableType(schema))
      throw new Error(`${name}.${key}: optional and nullable requires a three-state type`);
    if (!required) {
      fields.push(
        `#[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "${coding}::optional")]`,
        `pub ${identifier}: Option<${type}>,`,
      );
    } else {
      if (nullableType(schema)) fields.push(`#[serde(deserialize_with = "${coding}::nullable")]`);
      fields.push(`pub ${identifier}: ${type},`);
    }
  }
  for (const key of node.required ?? [])
    if (!Object.hasOwn(node.properties, key))
      throw new Error(`${name}: unknown required key ${key}`);
  return [
    derive,
    '#[serde(remote = "Self", deny_unknown_fields)]',
    `pub struct ${name} {`,
    ...fields,
    '}',
    `${coding}::strict_object!(${name});`,
  ].join('\n');
}

function union(name, node, typeOf) {
  assertShape(node, name, ['anyOf']);
  if (node.anyOf.every(stringLiteral)) return stringEnum(name, node.anyOf);
  const tags = taggedCases(node.anyOf);
  return [
    derive,
    '#[serde(untagged)]',
    `pub enum ${name} {`,
    ...node.anyOf.map((variant, index) => {
      const label = tags ? variantName(tags[index]) : `Variant${index + 1}`;
      const type = typeOf(variant, `${name}${label}`);
      // Complex alternatives may differ substantially in size, and widget nodes can recurse.
      return `${label}(${variant.type === 'object' ? `Box<${type}>` : type}),`;
    }),
    '}',
  ].join('\n');
}

function definition(name, node, typeOf) {
  if (node.anyOf) return union(name, node, typeOf);
  switch (node.type) {
    case 'object': {
      if (!node.patternProperties) return object(name, node, typeOf);
      const entries = Object.entries(node.patternProperties);
      if (entries.length !== 1 || node.additionalProperties !== false || node.properties)
        throw new Error(`${name}: unsupported patternProperties layout`);
      const [pattern, value] = entries[0];
      const type = `std::collections::BTreeMap<String, ${typeOf(value, `${name}Value`)}>`;
      return constrained(name, type, checkPattern(pattern, '&value', 'keys'), false);
    }
    case 'array': {
      const checks = size(node, 'minItems', 'maxItems', 'value.len()');
      if (node.uniqueItems) checks.push(`${coding}::unique(&value)?;`);
      const type = `Vec<${typeOf(node.items, `${name}Item`)}>`;
      return checks.length ? constrained(name, type, checks, false) : `pub type ${name} = ${type};`;
    }
    case 'string': {
      if (stringLiteral(node)) return stringEnum(name, [node]);
      const checks = size(node, 'minLength', 'maxLength', 'value.chars().count()');
      if (node.pattern) checks.push(...checkPattern(node.pattern, '&value', 'pattern'));
      if (node.format) {
        if (node.format !== 'date-time')
          throw new Error(`${name}: unsupported format ${node.format}`);
        checks.push(`${coding}::date_time(&value)?;`);
      }
      if (!checks.length) throw new Error(`${name}: unsupported string schema`);
      return constrained(name, 'String', checks, true);
    }
    case 'integer':
      return constrained(
        name,
        `${wire}::Integer`,
        [
          `${coding}::range(value.0, ${node.minimum ?? 'i64::MIN'}, ${node.maximum ?? 'i64::MAX'})?;`,
        ],
        true,
      );
    case 'number':
      return constrained(
        name,
        'f64',
        [
          `${coding}::range(value, ${float(node.minimum, 'f64::NEG_INFINITY')}, ${float(node.maximum, 'f64::INFINITY')})?;`,
        ],
        false,
      );
    default:
      throw new Error(`${name}: unsupported schema ${JSON.stringify(node)}`);
  }
}

const float = (value, fallback) => (value === undefined ? fallback : `${value}_f64`);

/** Intern equal shapes so shared Rust types keep their names and constraints across the wire. */
export function emitTypes(defs, groupOf) {
  const canonical = new Map();
  const reserved = new Set(Object.keys(defs));
  const pending = [];
  const groups = new Map();

  for (const [name, schema] of Object.entries(defs)) {
    const sig = signature(schema);
    const target = canonical.get(sig);
    pending.push({ name, schema, group: groupOf(name), target });
    if (!target && !primitive(schema) && !nullableType(schema)) canonical.set(sig, name);
  }

  const resolve = (schema, name, group) => {
    if (schema.$ref) {
      assertShape(schema, name, ['$ref']);
      for (const [key, value] of Object.entries(schema.$defs ?? {})) {
        if (!defs[key] || signature(defs[key]) !== signature(value))
          throw new Error(`${name}: unsupported nested definition ${key}`);
      }
      const ref = schema.$ref.replace(/^#\/\$defs\//, '');
      if (!Object.hasOwn(defs, ref)) throw new Error(`${name}: missing reference ${ref}`);
      return ref;
    }
    const nullable = nullableType(schema);
    if (nullable) return `Option<${resolve(nullable, name, group)}>`;
    assertShape(schema, name, schema.anyOf ? ['anyOf'] : (keywords[schema.type] ?? []));
    const simple = primitive(schema);
    if (simple) return simple;
    const sig = signature(schema);
    const existing = canonical.get(sig);
    if (existing) return existing;
    const original = name;
    let suffix = 2;
    while (reserved.has(name)) name = `${original}Wire${suffix++}`;
    reserved.add(name);
    canonical.set(sig, name);
    pending.push({ name, schema, group });
    return name;
  };

  for (const { name, schema, group, target } of pending) {
    const typeOf = (node, nested) => resolve(node, nested, group);
    assertShape(schema, name, schema.anyOf ? ['anyOf'] : (keywords[schema.type] ?? ['$ref']));
    const alias = target ?? primitive(schema) ?? (nullableType(schema) && typeOf(schema, name));
    const block = alias ? `pub type ${name} = ${alias};` : definition(name, schema, typeOf);
    const blocks = groups.get(group) ?? [];
    blocks.push(block);
    groups.set(group, blocks);
  }
  return groups;
}
