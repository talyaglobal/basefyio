import type { Translator } from '@/lib/i18n/translator';

/** The project an assistant answer was written for. */
export interface AnswerProject {
  id: string;
  name?: string;
}

/** The project of a request, kept with its answer: the open page can change before the answer is used. */
export function answerProject(ctx: { projectId?: string; projectName?: string }): { project?: AnswerProject } {
  return ctx.projectId ? { project: { id: ctx.projectId, ...(ctx.projectName ? { name: ctx.projectName } : {}) } } : {};
}

/** A saved project reference, or nothing when it is not one. */
export function savedProject(value: unknown): AnswerProject | undefined {
  const p = value as AnswerProject | null | undefined;
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) return undefined;
  return { id: p.id, ...(typeof p.name === 'string' && p.name ? { name: p.name } : {}) };
}

/**
 * Why the SQL of an answer must not run now, or null. SQL written for one project never runs on
 * another one that happens to be open.
 */
export function otherProjectNotice(
  project: AnswerProject | undefined,
  openProjectId: string | undefined,
  t: Translator<'assistant.project'>,
): string | null {
  if (!project || project.id === openProjectId) return null;
  return project.name ? t('writtenFor', { name: project.name }) : t('writtenForOther');
}

/**
 * The project a message names, or null when it names none or when it is not clear which. Names are
 * matched as whole words, and a longer name wins over a shorter one inside it ("shop-eu" over "shop").
 */
export function mentionedProject<P extends { id: string; name: string }>(text: string, projects: readonly P[]): P | null {
  const lower = text.toLowerCase();
  const isWord = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}_-]/u.test(ch);
  const found = projects.filter(({ name }) => {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return false;
    for (let at = lower.indexOf(wanted); at !== -1; at = lower.indexOf(wanted, at + 1)) {
      if (!isWord(lower[at - 1]) && !isWord(lower[at + wanted.length])) return true;
    }
    return false;
  });
  const outer = found.filter(
    (p) => !found.some((q) => q.name.length > p.name.length && q.name.toLowerCase().includes(p.name.trim().toLowerCase())),
  );
  return outer.length === 1 ? outer[0] : null;
}
