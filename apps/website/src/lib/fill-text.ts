/**
 * Puts values into the {name} places of a message that was already formatted on the server, for a
 * client component that gets its words as props: the server passes "{query}" as the value of
 * `query`, the browser fills it in here, and the message formatter stays off the page. One pass, so
 * a value that itself holds "{...}" or "$&" is shown as typed. A name without a value stays as it is.
 */
export function fillParts<Value>(template: string, values: Record<string, Value>): Array<string | Value> {
  // Splitting on a captured group puts the names at the odd places.
  return template.split(/\{(\w+)\}/).map((part, i) => (i % 2 === 0 ? part : Object.hasOwn(values, part) ? values[part] : `{${part}}`));
}

/** fillParts for plain text. */
export function fillText(template: string, values: Record<string, string>): string {
  return fillParts(template, values).join("");
}
