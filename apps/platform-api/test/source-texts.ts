import * as ts from 'typescript';

/** Helpers of the specs that read the texts a service can write out of its source. */

/** What else an expression stands for (a constant, a parameter): the expressions to look at instead. */
export type Resolve = (node: ts.Expression) => ts.Expression[] | undefined;

const code = (node: ts.Node) => `{${node.getText().replace(/\s+/g, ' ').replace(/[{}]/g, '')}}`;

/** Every text an expression can be, each value in it as `{expression}`: both sides of a condition, and a sum of strings in one piece. */
export function texts(node: ts.Expression, resolve: Resolve = () => undefined): string[] {
  const all = (n: ts.Expression) => texts(n, resolve);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return all(node.expression);
  if (ts.isConditionalExpression(node)) return resolve(node)?.flatMap(all) ?? [...all(node.whenTrue), ...all(node.whenFalse)];
  if (ts.isTemplateExpression(node)) {
    let out = [node.head.text];
    for (const span of node.templateSpans) {
      const known = ts.isConditionalExpression(span.expression) || resolve(span.expression);
      const values = known ? all(span.expression) : [code(span.expression)];
      out = out.flatMap((head) => values.map((v) => head + v + span.literal.text));
    }
    return out;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return all(node.left).flatMap((a) => all(node.right).map((b) => a + b));
  }
  return resolve(node)?.flatMap(all) ?? [code(node)];
}

/**
 * The text as it could read at run time, once for every way to fill in up to four values with the samples. Values
 * past the fourth take the sample of the fourth.
 */
export function* examples(text: string, samples: readonly string[]): Generator<string> {
  const parts = text.split(/\{[^{}]*\}/);
  const slots = Math.min(parts.length - 1, 4);
  for (let n = 0; n < samples.length ** slots; n++) {
    let out = parts[0];
    for (let i = 1; i < parts.length; i++) out += samples[Math.floor(n / samples.length ** Math.min(i - 1, slots - 1)) % samples.length] + parts[i];
    yield out;
  }
}
