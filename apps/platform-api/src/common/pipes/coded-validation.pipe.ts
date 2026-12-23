import { BadRequestException, ValidationError, ValidationPipe } from '@nestjs/common';

type Details = Record<string, unknown>;
type Coded = { code?: string; details?: Details; detailsByMessage?: Record<string, Details> };

const flatten = (errors: ValidationError[]): ValidationError[] => errors.flatMap((e) => [e, ...flatten(e.children ?? [])]);

/**
 * The global ValidationPipe, plus a `code` when a rule carries one (`context: { code, details }` in its
 * options, or `detailsByMessage`). Status and messages are untouched. The code is given only when every message of the answer has
 * the same one: a page that shows its own text for a code would otherwise hide the other messages.
 * `details` are those of the first message; `details.rules` names every broken rule.
 */
export class CodedValidationPipe extends ValidationPipe {
  createExceptionFactory() {
    const base = super.createExceptionFactory();
    return (errors: ValidationError[] = []) => {
      const exception = base(errors);
      const rules = flatten(errors).flatMap((e) =>
        Object.entries(e.constraints ?? {}).map(([type, message]) => {
          const context = (e.contexts?.[type] ?? {}) as Coded;
          return { code: context.code, details: context.detailsByMessage?.[message] ?? context.details };
        }),
      );
      const code = rules[0]?.code;
      if (!code || !(exception instanceof BadRequestException) || rules.some((r) => r.code !== code)) return exception;
      const names = rules.map((r) => r.details?.rule).filter(Boolean);
      const details = { ...rules[0].details, ...(names.length ? { rules: names } : {}) };
      return new BadRequestException({
        ...(exception.getResponse() as object),
        code,
        ...(Object.keys(details).length ? { details } : {}),
      });
    };
  }
}
