import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import assistant from '../../messages/en/assistant.json';
import { answerProject, mentionedProject, otherProjectNotice as noticeOf, savedProject, type AnswerProject } from '../ai-project';

const t = createTranslator({ locale: 'en', messages: { assistant }, namespace: 'assistant.project' });
const otherProjectNotice = (project: AnswerProject | undefined, open: string | undefined) => noticeOf(project, open, t);

describe('SQL of an assistant answer', () => {
  const answer = answerProject({ projectId: 'a', projectName: 'shop' });

  it('runs on the project it was written for only', () => {
    expect(otherProjectNotice(answer.project, 'a')).toBeNull();
    expect(otherProjectNotice(answer.project, 'b')).toBe('This was written for "shop". Open that project to run it.');
    expect(otherProjectNotice(answer.project, undefined)).toContain('"shop"');
    expect(otherProjectNotice({ id: 'a' }, 'b')).toContain('another project');
  });

  it('has no project when none was open', () => {
    expect(answerProject({})).toEqual({});
    expect(otherProjectNotice(undefined, 'b')).toBeNull();
  });

  it('keeps its project in the saved history', () => {
    expect(savedProject(JSON.parse(JSON.stringify(answer.project)))).toEqual({ id: 'a', name: 'shop' });
    for (const bad of [null, undefined, 'a', {}, { id: 3 }, { id: '' }]) expect(savedProject(bad)).toBeUndefined();
  });
});

describe('the project a message names', () => {
  const projects = ['a', 'shop', 'shop-eu', 'Magaza'].map((name) => ({ id: name, name }));
  const named = (text: string) => mentionedProject(text, projects)?.id ?? null;

  it('is a whole word', () => {
    expect(named('list the tables of shop')).toBe('shop');
    expect(named('how many tables are there?')).toBeNull();
    expect(named('count rows in workshop')).toBeNull();
    expect(named('MAGAZA: count users')).toBe('Magaza');
  });

  it('is the longer name when one contains the other', () => {
    expect(named('show shop-eu users')).toBe('shop-eu');
  });

  it('is nobody when two are named', () => {
    expect(named('compare shop and magaza')).toBeNull();
  });
});
