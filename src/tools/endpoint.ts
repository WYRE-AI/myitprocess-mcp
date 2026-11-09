/**
 * Builds a read-only list tool from a declarative description of one
 * myITprocess endpoint. Every endpoint in the vendor spec takes the same three
 * query parameters, so every tool validates and encodes them the same way:
 * - paginationRule -> flat `page` and `pageSize`, always sent (default 1 and
 *   100, pageSize capped at 100). The spec says an empty pagination rule
 *   returns every result, so it is never left out;
 * - queryFilters -> one `queryFilters=<JSON object>` per filter;
 * - sortingRules -> one `sortingRules=<JSON object>` per rule.
 * The filter/sort encoding follows the spec's form-style query parameters as
 * Swagger UI sends them; it is isolated in `listQuery` so it can be adjusted
 * in one place once confirmed against a live key.
 *
 * Filter and sort fields are limited to the documented, non-array fields of
 * the endpoint's response entity (the spec says arrays cannot be filtered or
 * sorted). A path `{placeholder}` is a positive integer ID.
 */
import type { Tool, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { API_PREFIX, vendorGet, type QueryPairs } from '../client.js';
import { ArgumentError } from '../types.js';
import { pathSegment } from '../validate.js';
import type { ToolArgs, ToolDef } from './types.js';

export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

export const MAX_PAGE_SIZE = 100;
export const MAX_FILTERS = 10;
export const MAX_SORT_RULES = 5;
const MAX_CONDITION = 500;

export const PREDICATES = ['equal', 'notEqual', 'greaterThan', 'lessThan', 'contains'] as const;
export const OPERATORS = ['and', 'or'] as const;
export const DIRECTIONS = ['asc', 'desc'] as const;

export interface Endpoint {
  name: string;
  description: string;
  /** Path below /public-api/v1, e.g. `/recommendations/{recommendation_id}/configurations`. */
  path: string;
  /** Description of the single integer `{placeholder}` in `path`, if any. */
  pathParam?: { name: string; description: string };
  /** Filterable and sortable fields (`field` or `field.property`). */
  fields: readonly string[];
}

function oneOf<T extends string>(value: unknown, key: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new ArgumentError(`"${key}" must be one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

function integer(value: unknown, key: string): number {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw new ArgumentError(`"${key}" must be an integer.`);
  if (n < 1) throw new ArgumentError(`"${key}" must be at least 1.`);
  return n;
}

/** A positive integer ID, strictly: no signs, spaces, exponents, or leading zeros. */
function positiveId(value: unknown, key: string): string {
  if (value === undefined || value === null) throw new ArgumentError(`"${key}" is required.`);
  const s = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof s !== 'string' || !/^[1-9]\d{0,14}$/.test(s)) {
    throw new ArgumentError(`"${key}" must be a positive integer ID.`);
  }
  return pathSegment(s, key);
}

function rules(value: unknown, key: string, max: number): Record<string, unknown>[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ArgumentError(`"${key}" must be an array.`);
  if (value.length > max) throw new ArgumentError(`"${key}" accepts at most ${max} entries.`);
  return value.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ArgumentError(`"${key}[${i}]" must be an object.`);
    return item as Record<string, unknown>;
  });
}

function onlyKeys(rule: Record<string, unknown>, at: string, allowed: readonly string[]): void {
  for (const k of Object.keys(rule)) if (!allowed.includes(k)) throw new ArgumentError(`"${at}" has unknown key "${k}".`);
}

function condition(rule: Record<string, unknown>, at: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(rule, 'condition')) throw new ArgumentError(`"${at}.condition" is required (use null to match an empty value).`);
  const v = rule.condition;
  if (v === null) return null;
  if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return String(v);
  if (typeof v !== 'string') throw new ArgumentError(`"${at}.condition" must be a string, number, boolean, or null.`);
  // eslint-disable-next-line no-control-regex
  if (v.length > MAX_CONDITION || /[\u0000-\u001f\u007f]/.test(v)) {
    throw new ArgumentError(`"${at}.condition" must be at most ${MAX_CONDITION} characters with no control characters.`);
  }
  return v;
}

/** Validates the shared list parameters and returns them as ordered wire pairs. */
export function listQuery(args: ToolArgs, fields: readonly string[]): QueryPairs {
  const pairs: Array<[string, string]> = [];
  const page = args.page === undefined || args.page === null ? 1 : integer(args.page, 'page');
  const size = args.page_size === undefined || args.page_size === null ? MAX_PAGE_SIZE : integer(args.page_size, 'page_size');
  pairs.push(['page', String(page)], ['pageSize', String(Math.min(size, MAX_PAGE_SIZE))]);

  rules(args.filters, 'filters', MAX_FILTERS).forEach((rule, i) => {
    const at = `filters[${i}]`;
    onlyKeys(rule, at, ['field', 'predicate', 'condition', 'operator']);
    const wire: Record<string, unknown> = {
      field: oneOf(rule.field, `${at}.field`, fields),
      predicate: oneOf(rule.predicate, `${at}.predicate`, PREDICATES),
      condition: condition(rule, at),
    };
    if (rule.operator !== undefined && rule.operator !== null) wire.operator = oneOf(rule.operator, `${at}.operator`, OPERATORS);
    pairs.push(['queryFilters', JSON.stringify(wire)]);
  });

  rules(args.sort, 'sort', MAX_SORT_RULES).forEach((rule, i) => {
    const at = `sort[${i}]`;
    onlyKeys(rule, at, ['field', 'direction']);
    const direction = rule.direction === undefined || rule.direction === null ? 'asc' : oneOf(rule.direction, `${at}.direction`, DIRECTIONS);
    pairs.push(['sortingRules', JSON.stringify({ field: oneOf(rule.field, `${at}.field`, fields), direction })]);
  });

  return pairs;
}

const LIST_NOTE =
  ' Returns one page as {page, pageSize, totalCount, items}; use page and page_size (max 100) to move through results, since this tool never fetches more than one page.' +
  ' The API allows 50 requests per minute per IT provider, shared with every other integration using this API key, so prefer filters over paging through everything.';

function inputSchema(spec: Endpoint): Tool['inputSchema'] {
  const field = { type: 'string', enum: [...spec.fields], description: 'Field to match; nested fields use "field.property".' };
  const properties: Record<string, object> = {};
  if (spec.pathParam) properties[spec.pathParam.name] = { type: 'integer', minimum: 1, description: spec.pathParam.description };
  properties.page = { type: 'integer', minimum: 1, description: 'Page number, starting at 1 (default 1).' };
  properties.page_size = { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, description: `Results per page (default and maximum ${MAX_PAGE_SIZE}; larger values are capped).` };
  properties.filters = {
    type: 'array',
    maxItems: MAX_FILTERS,
    description: 'Filters applied server-side. Available predicates depend on the field type.',
    items: {
      type: 'object',
      properties: {
        field,
        predicate: { type: 'string', enum: [...PREDICATES] },
        condition: { type: ['string', 'number', 'boolean', 'null'], description: 'Value to compare against (null matches an empty value).' },
        operator: { type: 'string', enum: [...OPERATORS], description: 'How this filter combines with the previous one (default and).' },
      },
      required: ['field', 'predicate', 'condition'],
      additionalProperties: false,
    },
  };
  properties.sort = {
    type: 'array',
    maxItems: MAX_SORT_RULES,
    description: 'Sort rules, applied in order.',
    items: {
      type: 'object',
      properties: { field, direction: { type: 'string', enum: [...DIRECTIONS], description: 'Default asc.' } },
      required: ['field'],
      additionalProperties: false,
    },
  };
  return { type: 'object', properties, ...(spec.pathParam ? { required: [spec.pathParam.name] } : {}), additionalProperties: false };
}

export function endpointTool(spec: Endpoint): ToolDef {
  const placeholders = [...spec.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  if (placeholders.join() !== (spec.pathParam ? spec.pathParam.name : '')) {
    throw new Error(`${spec.name}: pathParam must match the placeholder in ${spec.path}.`);
  }

  return {
    tier: 'read',
    tool: { name: spec.name, description: spec.description + LIST_NOTE, inputSchema: inputSchema(spec), annotations: READ_ONLY },
    handler: (args: ToolArgs, creds) => {
      const path = API_PREFIX + spec.path.replace(/\{(\w+)\}/g, (_match, key: string) => positiveId(args[key], key));
      return vendorGet(creds, path, listQuery(args, spec.fields));
    },
  };
}
