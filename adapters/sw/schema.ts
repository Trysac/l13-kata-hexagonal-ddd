// Browser-safe validation of request bodies against the vendored JSON Schemas (spec schemas/*),
// for the service-worker adapter. Ajv compiles validators with `new Function`, adds about 120 KB
// to the bundle and needs a CSP with 'unsafe-eval'; this interpreter covers exactly the keywords
// the request schemas use (checked against Ajv by test/schema.test.ts) and reports errors the way
// packages/shared/src/http.ts does: one `{ pointer, detail }` per failed keyword, with the missing
// or unexpected property appended for `required` and `additionalProperties`.
//
// Unsupported keywords throw at validation time, so a spec bump that starts using one fails the
// tests instead of passing bodies unchecked.
import auth from "../../vendor/katajam-spec/schemas/auth.schema.json" with { type: "json" };
import common from "../../vendor/katajam-spec/schemas/common.schema.json" with { type: "json" };
import jamRequests from "../../vendor/katajam-spec/schemas/jam-requests.schema.json" with { type: "json" };
import jam from "../../vendor/katajam-spec/schemas/jam.schema.json" with { type: "json" };
import rating from "../../vendor/katajam-spec/schemas/rating.schema.json" with { type: "json" };
import submission from "../../vendor/katajam-spec/schemas/submission.schema.json" with { type: "json" };
import team from "../../vendor/katajam-spec/schemas/team.schema.json" with { type: "json" };
import webhook from "../../vendor/katajam-spec/schemas/webhook.schema.json" with { type: "json" };

export const SCHEMA_BASE = "https://katajam.example/schemas/";

export interface Issue {
  pointer: string;
  detail: string;
}

type Schema = { [k: string]: unknown } | boolean;

/** Keywords that only annotate (no assertion). */
const ANNOTATIONS = new Set([
  "$schema",
  "$id",
  "$defs",
  "title",
  "description",
  "default",
  "examples",
]);
const HANDLED = new Set([
  "$ref",
  "type",
  "enum",
  "const",
  "required",
  "properties",
  "additionalProperties",
  "propertyNames",
  "minProperties",
  "items",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minimum",
  "maximum",
  "anyOf",
  "oneOf",
]);

const docs = new Map<string, Schema>(
  [auth, common, jamRequests, jam, rating, submission, team, webhook].map((d) => [
    (d as { $id: string }).$id,
    d as Schema,
  ]),
);

const typeOf = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v;

const hasType = (v: unknown, t: string): boolean =>
  t === "integer"
    ? Number.isInteger(v)
    : t === "number"
      ? typeof v === "number" && Number.isFinite(v)
      : typeOf(v) === t;

const deepEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const escape = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");

// Formats as ajv-formats checks them in its default ("full") mode.
const DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isDate = (s: string): boolean => {
  const m = /^(\d\d\d\d)-(\d\d)-(\d\d)$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= (mo === 2 && leap ? 29 : DAYS[mo]!);
};
const isTime = (s: string): boolean => {
  const m = /^(\d\d):(\d\d):(\d\d(?:\.\d+)?)(z|([+-])(\d\d)(?::?(\d\d))?)$/i.exec(s);
  if (!m) return false;
  const [hr, min, sec] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const tzH = Number(m[6] ?? 0);
  const tzM = Number(m[7] ?? 0);
  if (tzH > 23 || tzM > 59) return false;
  if (hr <= 23 && min <= 59 && sec < 60) return true;
  // Leap second: 23:59:60 in UTC once the offset is applied.
  const sign = m[5] === "-" ? -1 : 1;
  const utcMin = min - tzM * sign;
  const utcHr = hr - tzH * sign - (utcMin < 0 ? 1 : 0);
  return (utcHr === 23 || utcHr === -1) && (utcMin === 59 || utcMin === -1) && sec < 61;
};
const FORMATS: Record<string, (s: string) => boolean> = {
  "date-time": (s) => {
    const parts = s.split(/t|\s/i);
    return parts.length === 2 && isDate(parts[0]!) && isTime(parts[1]!);
  },
  // An absolute URI: a scheme, no whitespace or control characters, and parseable by WHATWG URL.
  uri: (s) =>
    /^[a-z][a-z0-9+.-]*:\S*$/i.test(s) && ![...s].some(isControl) && /\/|:/.test(s) && canParse(s),
};
const isControl = (c: string): boolean => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f;
const canParse = (s: string): boolean => {
  try {
    new URL(s);
    return true;
  } catch {
    return false;
  }
};

const resolve = (ref: string, base: string): { schema: Schema; base: string } => {
  const url = new URL(ref, base);
  const id = `${url.origin}${url.pathname}`;
  let schema = docs.get(id);
  if (schema === undefined) throw new Error(`schema ${id} is not bundled in adapters/sw`);
  const fragment = decodeURIComponent(url.hash.slice(1));
  for (const key of fragment.split("/").slice(1)) {
    const next: unknown =
      typeof schema === "object" ? schema[key.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
    if (next === undefined) throw new Error(`unresolvable $ref ${ref} from ${base}`);
    schema = next as Schema;
  }
  return { schema, base: id };
};

function check(schema: Schema, value: unknown, path: string, base: string, out: Issue[]): void {
  if (schema === true) return;
  if (schema === false) {
    out.push({ pointer: path, detail: "boolean schema is false" });
    return;
  }
  for (const k of Object.keys(schema))
    if (!HANDLED.has(k) && !ANNOTATIONS.has(k))
      throw new Error(`JSON Schema keyword ${k} is not supported by adapters/sw/schema.ts`);
  const s = schema as {
    $ref?: string;
    type?: string | string[];
    enum?: unknown[];
    const?: unknown;
    required?: string[];
    properties?: Record<string, Schema>;
    additionalProperties?: Schema;
    propertyNames?: Schema;
    minProperties?: number;
    items?: Schema;
    minItems?: number;
    maxItems?: number;
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    format?: string;
    minimum?: number;
    maximum?: number;
    anyOf?: Schema[];
    oneOf?: Schema[];
  };
  const fail = (detail: string, pointer = path) => out.push({ pointer, detail });

  if (s.$ref !== undefined) {
    const target = resolve(s.$ref, base);
    check(target.schema, value, path, target.base, out);
  }
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    // Like Ajv with allErrors: typed keywords below are guarded by the actual type of the value,
    // untyped ones (const, enum, anyOf, oneOf) still run.
    if (!types.some((t) => hasType(value, t))) fail(`must be ${types.join(",")}`);
  }
  if (s.const !== undefined && !deepEqual(value, s.const)) fail("must be equal to constant");
  if (s.enum !== undefined && !s.enum.some((e) => deepEqual(value, e)))
    fail("must be equal to one of the allowed values");

  if (typeof value === "string") {
    const length = [...value].length; // code points, as Ajv counts them
    if (s.minLength !== undefined && length < s.minLength)
      fail(`must NOT have fewer than ${s.minLength} characters`);
    if (s.maxLength !== undefined && length > s.maxLength)
      fail(`must NOT have more than ${s.maxLength} characters`);
    if (s.pattern !== undefined && !new RegExp(s.pattern, "u").test(value))
      fail(`must match pattern "${s.pattern}"`);
    if (s.format !== undefined) {
      const f = FORMATS[s.format];
      if (!f) throw new Error(`JSON Schema format ${s.format} is not supported`);
      if (!f(value)) fail(`must match format "${s.format}"`);
    }
  }
  if (typeof value === "number") {
    if (s.minimum !== undefined && value < s.minimum) fail(`must be >= ${s.minimum}`);
    if (s.maximum !== undefined && value > s.maximum) fail(`must be <= ${s.maximum}`);
  }
  if (Array.isArray(value)) {
    if (s.minItems !== undefined && value.length < s.minItems)
      fail(`must NOT have fewer than ${s.minItems} items`);
    if (s.maxItems !== undefined && value.length > s.maxItems)
      fail(`must NOT have more than ${s.maxItems} items`);
    if (s.items !== undefined)
      value.forEach((item, i) => check(s.items!, item, `${path}/${i}`, base, out));
  }
  if (typeOf(value) === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    for (const r of s.required ?? [])
      if (!Object.hasOwn(obj, r))
        fail(`must have required property '${r}'`, `${path}/${escape(r)}`);
    if (s.minProperties !== undefined && keys.length < s.minProperties)
      fail(`must NOT have fewer than ${s.minProperties} properties`);
    if (s.propertyNames !== undefined)
      for (const k of keys) {
        const name = run(s.propertyNames, k, path, base);
        if (name.length)
          out.push(...name, { pointer: path, detail: "property name must be valid" });
      }
    for (const k of keys) {
      const child = `${path}/${escape(k)}`;
      const prop = s.properties?.[k];
      if (prop !== undefined) check(prop, obj[k], child, base, out);
      else if (s.additionalProperties === false) fail("must NOT have additional properties", child);
      else if (s.additionalProperties !== undefined)
        check(s.additionalProperties, obj[k], child, base, out);
    }
  }
  if (s.anyOf !== undefined) {
    const branches = s.anyOf.map((b) => run(b, value, path, base));
    if (!branches.some((b) => b.length === 0))
      out.push(...branches.flat(), { pointer: path, detail: "must match a schema in anyOf" });
  }
  if (s.oneOf !== undefined) {
    const branches = s.oneOf.map((b) => run(b, value, path, base));
    const passing = branches.filter((b) => b.length === 0).length;
    if (passing === 0) out.push(...branches.flat());
    if (passing !== 1) fail("must match exactly one schema in oneOf");
  }
}

const run = (schema: Schema, value: unknown, path: string, base: string): Issue[] => {
  const out: Issue[] = [];
  check(schema, value, path, base, out);
  return out;
};

/**
 * Validates `body` against `<file>#/$defs/<def>` (the same reference adapters/rest passes to the
 * chassis) and returns the issues; an empty list means valid.
 */
export function validate(schemaRef: string, body: unknown): Issue[] {
  const { schema, base } = resolve(schemaRef, SCHEMA_BASE);
  return run(schema, body, "", base);
}
