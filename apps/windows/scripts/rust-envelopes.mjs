import { isDeepStrictEqual } from 'node:util';
import { rustString, snake, variantName } from './rust-syntax.mjs';

const literal = (value) => ({ type: typeof value, const: value });
const id = { type: 'integer', minimum: 1 };
const errorText = { type: 'string', maxLength: 2000 };
const closed = (properties) => ({
  type: 'object',
  required: Object.keys(properties),
  properties,
  additionalProperties: false,
});

function assertEnvelope(schema, name, variants) {
  if (!isDeepStrictEqual(schema.$defs[name], { anyOf: variants }))
    throw new Error(`${name} no longer matches the dispatch envelope.`);
}

function validatorBlock(name, entries) {
  return [
    `pub(crate) const ${name}: &[(&str, crate::bridge::coding::Validator)] = &[`,
    ...entries.flatMap(([method, type]) => [
      '(',
      `    ${rustString(method)},`,
      `    crate::bridge::coding::Validator::of::<${type}>(),`,
      '),',
    ]),
    '];',
  ].join('\n');
}

export function bridgeSections(schema, userApp = false) {
  const bridge = schema['x-bridge'];
  const named = (methods, suffix) =>
    methods.map((method) => [method, `${userApp ? 'UserApp' : ''}${variantName(method)}${suffix}`]);

  const calls = named(bridge.calls, 'Params');
  const results = named(bridge.calls, 'Result');
  const posts = named(bridge.posts, 'Post');
  const events = named(bridge.events ?? [], 'Event');
  const defs = schema.$defs;

  for (const [method, type] of [...calls, ...results, ...posts, ...events])
    if (!Object.hasOwn(defs, type)) throw new Error(`${method}: missing ${type}`);

  const call = ([name, params]) =>
    closed({
      type: literal('call'),
      ...(!userApp && { id }),
      method: literal(name),
      params: defs[params],
    });
  const post = ([name, params]) =>
    closed({ type: literal('post'), method: literal(name), params: defs[params] });
  assertEnvelope(schema, userApp ? 'UserAppMessage' : 'JsMessage', [
    ...calls.map(call),
    ...posts.map(post),
  ]);
  if (!userApp)
    assertEnvelope(schema, 'SwiftMessage', [
      closed({ type: literal('result'), id, value: {} }),
      closed({ type: literal('error'), id, message: errorText }),
      ...events.map(([name, payload]) =>
        closed({ type: literal('event'), event: literal(name), payload: defs[payload] }),
      ),
    ]);

  const metadata = Object.entries(bridge)
    .filter(([, value]) => !Array.isArray(value))
    .map(([key, value]) => constant(key, value));
  const counts = [
    `pub const CALL_COUNT: usize = ${calls.length};`,
    `pub const POST_COUNT: usize = ${posts.length};`,
    `pub const EVENT_COUNT: usize = ${events.length};`,
    `pub const DEFINITION_COUNT: usize = ${Object.keys(defs).length};`,
  ];
  if (!userApp) counts.push(`pub const ERROR_MAX_LENGTH: usize = ${errorText.maxLength};`);

  return [
    ['contract', [[...metadata, ...counts].join('\n')]],
    ['call_params', blocks('CALLS', calls)],
    ['call_results', blocks('RESULTS', results)],
    ['post_params', blocks('POSTS', posts)],
    ...(!userApp ? [['event_payloads', blocks('EVENTS', events)]] : []),
  ];
}

/** Long method tables stay within budget even if rustfmt expands each tuple to four lines. */
function blocks(name, entries) {
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : Number(a !== b)));
  const chunks = [];
  for (let index = 0; index < sorted.length; index += 45)
    chunks.push(sorted.slice(index, index + 45));
  const names = chunks.map((_, index) => `${name}_${index + 1}`);
  return [
    ...chunks.map((chunk, index) => validatorBlock(names[index], chunk)),
    `pub(crate) const ${name}: &[&[(&str, crate::bridge::coding::Validator)]] = &[${names.join(', ')}];`,
  ];
}

function constant(key, value) {
  const name = snake(key).toUpperCase();
  if (typeof value === 'number') return `pub const ${name}: usize = ${value};`;
  if (typeof value === 'string') return `pub const ${name}: &str = ${rustString(value)};`;
  throw new Error(`Unsupported contract constant ${key}`);
}

export function shellContract({ modules, ...limits }) {
  return [
    'pub const MODULES: &[(&str, &[&str])] = &[',
    ...Object.entries(modules).map(
      ([module, ops]) => `(${rustString(module)}, &[${ops.map(rustString).join(', ')}]),`,
    ),
    '];',
    ...Object.entries(limits).map(([key, value]) => constant(key, value)),
  ].join('\n');
}

export function widgetContract(limits) {
  return Object.entries(limits)
    .map(([key, value]) => constant(key, value))
    .join('\n');
}
