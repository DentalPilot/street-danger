import { bboxSQL, makeParamBag, sanitizeSince, parseTod, parseDow } from '../helpers';

describe('bboxSQL', () => {
  it('returns empty string when no bbox provided', () => {
    expect(bboxSQL({})).toBe('');
    expect(bboxSQL({ other: 'value' })).toBe('');
  });

  it('returns ST_MakeEnvelope for valid bbox', () => {
    const result = bboxSQL({ bbox: '-79.45,43.62,-79.34,43.70' });
    expect(result).toBe('ST_MakeEnvelope(-79.45, 43.62, -79.34, 43.7, 4326)');
  });

  it('returns empty string for invalid bbox', () => {
    expect(bboxSQL({ bbox: 'invalid' })).toBe('');
    expect(bboxSQL({ bbox: '1,2,3' })).toBe('');
    expect(bboxSQL({ bbox: 'a,b,c,d' })).toBe('');
  });
});

describe('makeParamBag', () => {
  it('creates incrementing parameter placeholders', () => {
    const bag = makeParamBag();
    expect(bag.add('hello')).toBe('$1');
    expect(bag.add(42)).toBe('$2');
    expect(bag.add(true)).toBe('$3');
    expect(bag.params).toEqual(['hello', 42, true]);
  });
});

describe('sanitizeSince', () => {
  it('accepts valid interval strings', () => {
    expect(sanitizeSince('30 days')).toBe('30 days');
    expect(sanitizeSince('1 year')).toBe('1 year');
    expect(sanitizeSince('6 months')).toBe('6 months');
    expect(sanitizeSince('2 weeks')).toBe('2 weeks');
    expect(sanitizeSince('12 hours')).toBe('12 hours');
    expect(sanitizeSince('30 minutes')).toBe('30 minutes');
  });

  it('returns default for invalid input', () => {
    expect(sanitizeSince(undefined)).toBe('180 days');
    expect(sanitizeSince('')).toBe('180 days');
    expect(sanitizeSince("'; DROP TABLE incidents; --")).toBe('180 days');
    expect(sanitizeSince('abc')).toBe('180 days');
  });
});

describe('parseTod', () => {
  it('parses valid time-of-day ranges', () => {
    expect(parseTod('7-10')).toEqual({ a: 7, b: 10, wraps: false });
    expect(parseTod('22-5')).toEqual({ a: 22, b: 5, wraps: true });
    expect(parseTod('0-23')).toEqual({ a: 0, b: 23, wraps: false });
  });

  it('returns null for invalid input', () => {
    expect(parseTod(undefined)).toBeNull();
    expect(parseTod('')).toBeNull();
    expect(parseTod('abc')).toBeNull();
    expect(parseTod('25-10')).toBeNull();
    expect(parseTod('10-25')).toBeNull();
  });
});

describe('parseDow', () => {
  it('parses weekday/weekend', () => {
    expect(parseDow('weekday')).toEqual({ kind: 'weekday' });
    expect(parseDow('weekend')).toEqual({ kind: 'weekend' });
    expect(parseDow('WEEKDAY')).toEqual({ kind: 'weekday' });
  });

  it('parses day lists', () => {
    expect(parseDow('0,6')).toEqual({ kind: 'list', arr: [0, 6] });
    expect(parseDow('1,2,3')).toEqual({ kind: 'list', arr: [1, 2, 3] });
  });

  it('returns null for invalid input', () => {
    expect(parseDow(undefined)).toBeNull();
    expect(parseDow('')).toBeNull();
    expect(parseDow('abc')).toBeNull();
  });
});
