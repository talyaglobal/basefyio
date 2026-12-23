import { describe, expect, it } from 'vitest';
import { pastedDocument } from '../json-paste';
import { keepListed, lastFilledPage, latestRequest, uniqueById } from '../latest-request';

describe('pasting into a document editor', () => {
  const at = (value: string, start = value.length, end = start) => ({ value, selectionStart: start, selectionEnd: end });
  const doc = '{\n  "name": "Ada"\n}';

  it('lays out a whole document in an untouched editor or over everything', () => {
    expect(pastedDocument('{"a":1}', at('{\n  \n}', 4))).toBe('{\n  "a": 1\n}');
    expect(pastedDocument('[{"a":1}]', at(doc, 0, doc.length))).toBe('[\n  {\n    "a": 1\n  }\n]');
  });

  it('never replaces a document with a value pasted into it', () => {
    for (const value of ['42', '"text"', '{"nested":true}', 'null']) expect(pastedDocument(value, at(doc, 5))).toBeNull();
  });

  it('leaves text that is not a document to the browser', () => {
    expect(pastedDocument('"name": 1', at(''))).toBeNull();
    expect(pastedDocument('42', at(''))).toBeNull();
  });
});

it('only the newest request counts', () => {
  const list = latestRequest();
  const first = list.next();
  expect(first()).toBe(true);
  const second = list.next();
  expect([first(), second()]).toEqual([false, true]);
});

it('steps back to the last page that still has rows', () => {
  expect(lastFilledPage(2, 0, 100, 50)).toBe(1);
  expect(lastFilledPage(1, 0, 3, 50)).toBe(0);
  expect(lastFilledPage(0, 0, 0, 50)).toBeNull();
  expect(lastFilledPage(1, 0, 0, 50)).toBeNull();
  expect(lastFilledPage(1, 10, 60, 50)).toBeNull();
  expect(lastFilledPage(1, 0, 60, 50)).toBeNull();
});

it('keeps the ticks of items that are still listed', () => {
  expect([...keepListed(new Set(['a.txt', 'gone.txt', 'docs/']), ['docs/', 'a.txt', 'new.txt'])]).toEqual(['a.txt', 'docs/']);
});

it('lists an item once when two pages overlap', () => {
  const page = [{ id: 'a', n: 1 }, { id: 'b', n: 1 }];
  expect(uniqueById([...page, { id: 'b', n: 2 }, { id: 'c', n: 2 }])).toEqual([...page, { id: 'c', n: 2 }]);
});
