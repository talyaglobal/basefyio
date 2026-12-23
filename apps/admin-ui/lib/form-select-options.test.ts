import * as React from 'react';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_VALUE_SENTINEL,
  defaultOptionValue,
  flatOptions,
  fromRadixValue,
  makeChangeEvent,
  parseOptions,
  toRadixValue,
} from './form-select-options';

const h = React.createElement;

describe('empty-value sentinel', () => {
  it('maps the empty string to a non-empty sentinel and back', () => {
    expect(toRadixValue('')).toBe(EMPTY_VALUE_SENTINEL);
    expect(EMPTY_VALUE_SENTINEL).not.toBe('');
    expect(fromRadixValue(EMPTY_VALUE_SENTINEL)).toBe('');
  });
  it('leaves other values alone', () => {
    expect(toRadixValue('btree')).toBe('btree');
    expect(fromRadixValue('btree')).toBe('btree');
  });
});

describe('parseOptions', () => {
  it('reads options, disabled flag and the empty placeholder', () => {
    const entries = parseOptions([
      h('option', { key: 'a', value: '' }, 'Select table…'),
      h('option', { key: 'b', value: 'users', disabled: true }, 'users'),
    ]);
    expect(entries).toEqual([
      { kind: 'option', value: '', label: 'Select table…', disabled: false },
      { kind: 'option', value: 'users', label: 'users', disabled: true },
    ]);
  });
  it('flattens fragments and mapped arrays, ignoring falsy children', () => {
    const entries = parseOptions([
      false,
      null,
      h(React.Fragment, { key: 'f' }, h('option', { value: 'x' }, 'X'), [h('option', { key: 'y', value: 'y' }, 'Y')]),
    ]);
    expect(flatOptions(entries).map((o) => o.value)).toEqual(['x', 'y']);
  });
  it('falls back to the option text when no value is given', () => {
    const [o] = parseOptions(h('option', null, 'Plain'));
    expect(o).toMatchObject({ value: 'Plain' });
  });
  it('reads optgroups', () => {
    const entries = parseOptions(
      h('optgroup', { label: 'Group' }, h('option', { value: '1' }, 'One'), h('option', { value: '2' }, 'Two')),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'group', label: 'Group' });
    expect(flatOptions(entries).map((o) => o.value)).toEqual(['1', '2']);
  });
});

describe('defaultOptionValue', () => {
  it('is the first enabled option', () => {
    const entries = parseOptions([
      h('option', { key: 'a', value: 'a', disabled: true }, 'A'),
      h('option', { key: 'b', value: 'b' }, 'B'),
    ]);
    expect(defaultOptionValue(entries)).toBe('b');
  });
  it('is undefined without options', () => {
    expect(defaultOptionValue([])).toBeUndefined();
  });
});

describe('makeChangeEvent', () => {
  it('exposes the value on target and currentTarget', () => {
    const e = makeChangeEvent('hash', 'method');
    expect(e.target.value).toBe('hash');
    expect(e.currentTarget.value).toBe('hash');
    expect(e.target.name).toBe('method');
  });
});
