import { parseIntQuery } from './query-int';

it.each([[undefined, undefined], ['', undefined], ['0', 0], ['25', 25], ['-3', -3]])('reads %j as %j', (raw, n) => {
  expect(parseIntQuery('limit', raw)).toBe(n);
});

it.each(['abc', 'NaN', 'Infinity', '9'.repeat(40)])('refuses %j and names the parameter', (raw) => {
  expect(() => parseIntQuery('limit', raw)).toThrow('Query parameter "limit" must be a whole number');
});
