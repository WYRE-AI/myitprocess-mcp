import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildUrl } from '../client.js';
import { ALL_TOOL_DEFS, getDefaultToolset } from '../tools/index.js';
import { ArgumentError } from '../types.js';
import { pathSegment } from '../validate.js';
import { always, FAKE_API_KEY, jsonParams, mockMyITprocess, page, textOf } from './helpers.js';

beforeEach(() => {
  process.env.MYITPROCESS_API_KEY = FAKE_API_KEY;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.MYITPROCESS_API_KEY;
});

const dispatch = (name: string, args: Record<string, unknown> = {}) => getDefaultToolset().dispatch(name, args);

describe('one tool per documented endpoint', () => {
  it.each([
    ['myitprocess_clients_list', {}, '/public-api/v1/clients'],
    ['myitprocess_reviews_list', {}, '/public-api/v1/reviews'],
    ['myitprocess_reviews_overdue_categories_list', {}, '/public-api/v1/reviews/categories/overdue'],
    ['myitprocess_users_list', {}, '/public-api/v1/users'],
    ['myitprocess_initiatives_list', {}, '/public-api/v1/initiatives'],
    ['myitprocess_findings_list', {}, '/public-api/v1/findings'],
    ['myitprocess_meetings_list', {}, '/public-api/v1/meetings'],
    ['myitprocess_recommendations_list', {}, '/public-api/v1/recommendations'],
    ['myitprocess_recommendations_configurations_list', { recommendation_id: 42 }, '/public-api/v1/recommendations/42/configurations'],
  ])('%s -> GET %s', async (name, args, path) => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    const res = await dispatch(name, args);
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url.pathname).toBe(path);
  });

  it('covers exactly the 9 endpoints in the vendor spec', () => {
    expect(ALL_TOOL_DEFS.map((d) => d.tool.name).sort()).toEqual([
      'myitprocess_clients_list',
      'myitprocess_findings_list',
      'myitprocess_initiatives_list',
      'myitprocess_meetings_list',
      'myitprocess_recommendations_configurations_list',
      'myitprocess_recommendations_list',
      'myitprocess_reviews_list',
      'myitprocess_reviews_overdue_categories_list',
      'myitprocess_users_list',
    ]);
  });
});

describe('pagination passthrough', () => {
  it('always sends page=1 and pageSize=100 by default, never an empty pagination rule (which returns everything)', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    await dispatch('myitprocess_clients_list');
    expect(calls[0].url.search).toBe('?page=1&pageSize=100');
  });

  it('passes page and page_size through unchanged and makes exactly one request (no auto-paging)', async () => {
    const { calls } = mockMyITprocess([always(() => page([{ id: 'c1' }], { page: 3, pageSize: 10, totalCount: 500 }))]);
    const res = await dispatch('myitprocess_clients_list', { page: 3, page_size: 10 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url.searchParams.get('page')).toBe('3');
    expect(calls[0].url.searchParams.get('pageSize')).toBe('10');
    expect(JSON.parse(textOf(res))).toMatchObject({ page: 3, pageSize: 10, totalCount: 500 });
  });

  it('caps page_size at 100', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    await dispatch('myitprocess_findings_list', { page_size: 5000 });
    expect(calls[0].url.searchParams.get('pageSize')).toBe('100');
  });

  it.each([
    [{ page: 0 }, /"page" must be at least 1/],
    [{ page_size: 0 }, /"page_size" must be at least 1/],
    [{ page: 1.5 }, /"page" must be an integer/],
    [{ page: 'two' }, /"page" must be an integer/],
  ])('rejects bad pagination %j without calling upstream', async (args, why) => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    const res = await dispatch('myitprocess_clients_list', args);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(why);
    expect(calls).toHaveLength(0);
  });
});

describe('filters and sorting (array params)', () => {
  it('encodes each filter and sort rule as its own repeated JSON query value, in order', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    const res = await dispatch('myitprocess_reviews_list', {
      filters: [
        { field: 'status', predicate: 'equal', condition: 'VcioInProgress' },
        { field: 'client.name', predicate: 'contains', condition: 'Acme', operator: 'or' },
      ],
      sort: [{ field: 'vcioDueDate', direction: 'desc' }, { field: 'name' }],
    });
    expect(res.isError, textOf(res)).toBeFalsy();
    const url = calls[0].url;
    expect(url.searchParams.getAll('queryFilters')).toEqual([
      '{"field":"status","predicate":"equal","condition":"VcioInProgress"}',
      '{"field":"client.name","predicate":"contains","condition":"Acme","operator":"or"}',
    ]);
    expect(jsonParams(url, 'sortingRules')).toEqual([{ field: 'vcioDueDate', direction: 'desc' }, { field: 'name', direction: 'asc' }]);
    expect([...url.searchParams.keys()]).toEqual(['page', 'pageSize', 'queryFilters', 'queryFilters', 'sortingRules', 'sortingRules']);
  });

  it('sends number and boolean conditions as strings and keeps null', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    await dispatch('myitprocess_clients_list', {
      filters: [
        { field: 'isActive', predicate: 'equal', condition: true },
        { field: 'alignmentScore', predicate: 'lessThan', condition: 60 },
        { field: 'deactivatedDate', predicate: 'equal', condition: null },
      ],
    });
    expect(jsonParams(calls[0].url, 'queryFilters')).toEqual([
      { field: 'isActive', predicate: 'equal', condition: 'true' },
      { field: 'alignmentScore', predicate: 'lessThan', condition: '60' },
      { field: 'deactivatedDate', predicate: 'equal', condition: null },
    ]);
  });

  it('omits queryFilters and sortingRules entirely when empty', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    await dispatch('myitprocess_meetings_list', { filters: [], sort: [] });
    expect(calls[0].url.search).toBe('?page=1&pageSize=100');
  });

  it.each([
    [{ filters: [{ field: 'status', predicate: 'like', condition: 'x' }] }, /predicate.*equal, notEqual, greaterThan, lessThan, contains/],
    [{ filters: [{ field: 'status', predicate: 'equal', condition: 'x', operator: 'xor' }] }, /operator.*and, or/],
    [{ filters: [{ field: 'findingsIds', predicate: 'equal', condition: '1' }] }, /field.*must be one of/],
    [{ filters: [{ field: 'status', predicate: 'equal' }] }, /condition.*required/],
    [{ filters: [{ field: 'status', predicate: 'equal', condition: { $ne: 1 } }] }, /condition.*string, number, boolean, or null/],
    [{ filters: [{ field: 'status', predicate: 'equal', condition: 'x', extra: 1 }] }, /unknown key "extra"/],
    [{ filters: 'status=Accepted' }, /"filters" must be an array/],
    [{ filters: Array.from({ length: 11 }, () => ({ field: 'status', predicate: 'equal', condition: 'x' })) }, /at most 10/],
    [{ sort: [{ field: 'status', direction: 'up' }] }, /direction.*asc, desc/],
    [{ sort: [{ field: 'recommendationFeedback' }] }, /field.*must be one of/],
  ])('rejects invalid %j without calling upstream', async (args, why) => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    const res = await dispatch('myitprocess_recommendations_list', args);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(why);
    expect(calls).toHaveLength(0);
  });

  it('rejects a filter condition containing control characters', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    const res = await dispatch('myitprocess_clients_list', { filters: [{ field: 'name', predicate: 'contains', condition: 'a\u0000b' }] });
    expect(res.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('each tool exposes only the documented, non-array fields of its entity as filter/sort fields', () => {
    const fieldsOf = (name: string) => {
      const tool = ALL_TOOL_DEFS.find((d) => d.tool.name === name)!.tool;
      const filters = tool.inputSchema.properties!.filters as { items: { properties: { field: { enum: string[] } } } };
      return filters.items.properties.field.enum;
    };
    expect(fieldsOf('myitprocess_users_list')).toEqual(['id', 'firstName', 'lastName', 'roleName', 'lastLoginDate']);
    expect(fieldsOf('myitprocess_meetings_list')).toContain('client.name');
    expect(fieldsOf('myitprocess_initiatives_list')).not.toContain('recommendationsIds');
    expect(fieldsOf('myitprocess_recommendations_list')).not.toContain('findingsIds');
  });
});

describe('path parameter (recommendation_id)', () => {
  it.each(['../users', '..', '.', '1/../../users', '1%2F..', '%2e%2e', '1\\2', '42 ', '-1', '0', '1e3', 'abc', '', 1.5, -3, 0, true, null])(
    'rejects %j without calling upstream',
    async (value) => {
      const { calls } = mockMyITprocess([always(() => page([]))]);
      const res = await dispatch('myitprocess_recommendations_configurations_list', { recommendation_id: value });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/recommendation_id/);
      expect(calls).toHaveLength(0);
    },
  );

  it('accepts a numeric string and an integer', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    await dispatch('myitprocess_recommendations_configurations_list', { recommendation_id: '7' });
    await dispatch('myitprocess_recommendations_configurations_list', { recommendation_id: 8 });
    expect(calls.map((c) => c.url.pathname)).toEqual([
      '/public-api/v1/recommendations/7/configurations',
      '/public-api/v1/recommendations/8/configurations',
    ]);
  });

  it('is required', async () => {
    const res = await dispatch('myitprocess_recommendations_configurations_list', {});
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/"recommendation_id" is required/);
  });
});

describe('url construction guard', () => {
  it('percent-encodes a path segment and rejects separators and dot segments', () => {
    expect(pathSegment('a b', 'id')).toBe('a%20b');
    expect(pathSegment('x?y#z', 'id')).toBe('x%3Fy%23z');
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', '%2F', '%2e', 'a\u0001']) {
      expect(() => pathSegment(bad, 'id')).toThrow(ArgumentError);
    }
  });

  it('refuses any URL that leaves the fixed origin or the exact API path', () => {
    expect(buildUrl('/public-api/v1/clients').href).toBe('https://reporting.live.myitprocess.com/public-api/v1/clients');
    for (const bad of ['//evil.example.net/x', '/public-api/v1/../admin', '/other/clients', 'https://evil.example.net/public-api/v1/clients']) {
      expect(() => buildUrl(bad)).toThrow(ArgumentError);
    }
  });

  it('drops undeclared arguments (e.g. a smuggled base URL) before building the request', async () => {
    const { calls } = mockMyITprocess([always(() => page([]))]);
    await dispatch('myitprocess_clients_list', { baseUrl: 'https://evil.example.net', path: '/admin', pageSize: 999 });
    expect(calls[0].url.href).toBe('https://reporting.live.myitprocess.com/public-api/v1/clients?page=1&pageSize=100');
  });
});
