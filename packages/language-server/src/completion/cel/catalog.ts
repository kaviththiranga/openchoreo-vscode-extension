// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CEL functions and methods OpenChoreo templates can call: standard CEL
 * plus the cel-go extensions the template engine loads
 * (internal/template/custom_functions.go BaseCELExtensions: optional types,
 * strings, encoders, math, lists, sets, two-variable comprehensions).
 */

export interface Callable {
  name: string;
  /** Snippet inserted after the name, e.g. `(${1:x}, ${2:expr})`. */
  args: string;
  doc: string;
  /** Result type, for chaining: `same` (the receiver's type), `elem`, `inner`, or a type name. */
  returns?: string;
}

/** Methods by receiver: list, map, string, optional. */
export const METHODS: Record<'list' | 'map' | 'string' | 'optional', Callable[]> = {
  list: [
    { name: 'map', args: '(${1:x}, ${2:x})', doc: 'Transform each element: `list.map(x, expr)`, or filter and transform: `list.map(x, cond, expr)`.', returns: 'list' },
    { name: 'filter', args: '(${1:x}, ${2:condition})', doc: 'Keep the elements for which the condition is true.', returns: 'same' },
    { name: 'exists', args: '(${1:x}, ${2:condition})', doc: 'True if any element matches. Two-variable form: `exists(i, v, cond)`.', returns: 'bool' },
    { name: 'all', args: '(${1:x}, ${2:condition})', doc: 'True if every element matches. Two-variable form: `all(i, v, cond)`.', returns: 'bool' },
    { name: 'exists_one', args: '(${1:x}, ${2:condition})', doc: 'True if exactly one element matches.', returns: 'bool' },
    { name: 'existsOne', args: '(${1:i}, ${2:v}, ${3:condition})', doc: 'Two-variable form of exists_one.', returns: 'bool' },
    { name: 'transformList', args: '(${1:i}, ${2:v}, ${3:expr})', doc: 'Two-variable map over index and value: `transformList(i, v, [filter,] expr)`.', returns: 'list' },
    { name: 'transformMap', args: '(${1:i}, ${2:v}, ${3:expr})', doc: 'Build a map keyed by index: `transformMap(i, v, [filter,] expr)`.', returns: 'map' },
    { name: 'transformMapEntry', args: '(${1:i}, ${2:v}, ${3:{key: value}})', doc: 'Build a map from single-entry maps: `transformMapEntry(i, v, {k: v})`.', returns: 'map' },
    { name: 'sortBy', args: '(${1:x}, ${2:x.field})', doc: 'Sort by a key computed from each element.', returns: 'same' },
    { name: 'sort', args: '()', doc: 'Sort a list of comparable values.', returns: 'same' },
    { name: 'distinct', args: '()', doc: 'Remove duplicate elements, keeping the first.', returns: 'same' },
    { name: 'reverse', args: '()', doc: 'Reverse the order of the elements.', returns: 'same' },
    { name: 'flatten', args: '()', doc: 'Flatten one level of nested lists: `flatten()` or `flatten(depth)`.', returns: 'elem' },
    { name: 'slice', args: '(${1:0}, ${2:1})', doc: 'The elements from start (inclusive) to end (exclusive).', returns: 'same' },
    { name: 'first', args: '()', doc: 'The first element, as an optional.', returns: 'optional-elem' },
    { name: 'last', args: '()', doc: 'The last element, as an optional.', returns: 'optional-elem' },
    { name: 'join', args: '(${1:", "})', doc: 'Join a list of strings with a separator.', returns: 'string' },
    { name: 'size', args: '()', doc: 'Number of elements.', returns: 'int' },
  ],
  map: [
    { name: 'map', args: '(${1:k}, ${2:expr})', doc: 'Transform each key: `map.map(k, expr)`.', returns: 'list' },
    { name: 'filter', args: '(${1:k}, ${2:condition})', doc: 'Keys for which the condition is true.', returns: 'list' },
    { name: 'exists', args: '(${1:k}, ${2:condition})', doc: 'True if any key matches. Two-variable form: `exists(k, v, cond)`.', returns: 'bool' },
    { name: 'all', args: '(${1:k}, ${2:condition})', doc: 'True if every key matches. Two-variable form: `all(k, v, cond)`.', returns: 'bool' },
    { name: 'exists_one', args: '(${1:k}, ${2:condition})', doc: 'True if exactly one key matches.', returns: 'bool' },
    { name: 'transformList', args: '(${1:k}, ${2:v}, ${3:expr})', doc: 'A list from each key and value: `transformList(k, v, [filter,] expr)`.', returns: 'list' },
    { name: 'transformMap', args: '(${1:k}, ${2:v}, ${3:expr})', doc: 'Transform the values, keeping the keys: `transformMap(k, v, [filter,] expr)`.', returns: 'map' },
    { name: 'transformMapEntry', args: '(${1:k}, ${2:v}, ${3:{key: value}})', doc: 'A new map from single-entry maps.', returns: 'map' },
    { name: 'size', args: '()', doc: 'Number of entries.', returns: 'int' },
  ],
  string: [
    { name: 'contains', args: '(${1:"text"})', doc: 'True if the string contains the text.', returns: 'bool' },
    { name: 'startsWith', args: '(${1:"prefix"})', doc: 'True if the string starts with the prefix.', returns: 'bool' },
    { name: 'endsWith', args: '(${1:"suffix"})', doc: 'True if the string ends with the suffix.', returns: 'bool' },
    { name: 'matches', args: '(${1:"^regex$"})', doc: 'True if the string matches the RE2 regular expression.', returns: 'bool' },
    { name: 'size', args: '()', doc: 'Number of characters.', returns: 'int' },
    { name: 'charAt', args: '(${1:0})', doc: 'The character at an index.', returns: 'string' },
    { name: 'indexOf', args: '(${1:"text"})', doc: 'Index of the first occurrence, or -1.', returns: 'int' },
    { name: 'lastIndexOf', args: '(${1:"text"})', doc: 'Index of the last occurrence, or -1.', returns: 'int' },
    { name: 'lowerAscii', args: '()', doc: 'ASCII letters in lower case.', returns: 'string' },
    { name: 'upperAscii', args: '()', doc: 'ASCII letters in upper case.', returns: 'string' },
    { name: 'replace', args: '(${1:"old"}, ${2:"new"})', doc: 'Replace every occurrence (optionally at most n: `replace(a, b, n)`).', returns: 'string' },
    { name: 'split', args: '(${1:","})', doc: 'Split on a separator.', returns: 'list<string>' },
    { name: 'substring', args: '(${1:0}, ${2:5})', doc: 'The characters from start (inclusive) to end (exclusive).', returns: 'string' },
    { name: 'trim', args: '()', doc: 'Remove leading and trailing whitespace.', returns: 'string' },
    { name: 'format', args: '([${1:args}])', doc: 'Printf-style formatting: `"%s-%d".format([name, n])`.', returns: 'string' },
    { name: 'reverse', args: '()', doc: 'The characters in reverse order.', returns: 'string' },
  ],
  optional: [
    { name: 'hasValue', args: '()', doc: 'True if the optional has a value.', returns: 'bool' },
    { name: 'value', args: '()', doc: 'The value (an error if there is none).', returns: 'inner' },
    { name: 'orValue', args: '(${1:default})', doc: 'The value, or the default if there is none.', returns: 'inner' },
    { name: 'or', args: '(${1:other})', doc: 'This optional if it has a value, else the other optional.', returns: 'same' },
    { name: 'optMap', args: '(${1:v}, ${2:expr})', doc: 'Transform the value if there is one.', returns: 'optional' },
    { name: 'optFlatMap', args: '(${1:v}, ${2:expr})', doc: 'Transform the value into another optional.', returns: 'optional' },
  ],
};

/** Global functions and macros. */
export const GLOBALS: Callable[] = [
  { name: 'has', args: '(${1:a.b})', doc: 'True if the field is set: `has(parameters.replicas)`.', returns: 'bool' },
  { name: 'size', args: '(${1:value})', doc: 'Length of a list, map, string or bytes.', returns: 'int' },
  { name: 'int', args: '(${1:value})', doc: 'Convert to an integer.', returns: 'int' },
  { name: 'uint', args: '(${1:value})', doc: 'Convert to an unsigned integer.', returns: 'uint' },
  { name: 'double', args: '(${1:value})', doc: 'Convert to a double.', returns: 'double' },
  { name: 'string', args: '(${1:value})', doc: 'Convert to a string.', returns: 'string' },
  { name: 'bytes', args: '(${1:value})', doc: 'Convert to bytes.', returns: 'bytes' },
  { name: 'bool', args: '(${1:value})', doc: 'Convert to a bool.', returns: 'bool' },
  { name: 'dyn', args: '(${1:value})', doc: 'Treat a value as dynamically typed.', returns: 'dyn' },
  { name: 'type', args: '(${1:value})', doc: 'The type of a value.', returns: 'dyn' },
  { name: 'duration', args: '(${1:"1h"})', doc: 'A duration from a string such as "90s" or "1h30m".', returns: 'dyn' },
  { name: 'timestamp', args: '(${1:"2026-01-01T00:00:00Z"})', doc: 'A timestamp from an RFC 3339 string.', returns: 'dyn' },
  { name: 'matches', args: '(${1:text}, ${2:"^regex$"})', doc: 'True if the text matches the RE2 regular expression.', returns: 'bool' },
];

/** Namespaced functions: `math.greatest(…)`, `base64.encode(…)`, … */
export const NAMESPACES: Record<string, { doc: string; functions: Callable[] }> = {
  math: {
    doc: 'Math functions (cel-go math extension).',
    functions: [
      { name: 'greatest', args: '(${1:a}, ${2:b})', doc: 'The greatest of the arguments, or of a list.', returns: 'dyn' },
      { name: 'least', args: '(${1:a}, ${2:b})', doc: 'The least of the arguments, or of a list.', returns: 'dyn' },
      { name: 'ceil', args: '(${1:x})', doc: 'Round up to an integral double.', returns: 'double' },
      { name: 'floor', args: '(${1:x})', doc: 'Round down to an integral double.', returns: 'double' },
      { name: 'round', args: '(${1:x})', doc: 'Round half away from zero.', returns: 'double' },
      { name: 'trunc', args: '(${1:x})', doc: 'Drop the fractional part.', returns: 'double' },
      { name: 'abs', args: '(${1:x})', doc: 'Absolute value.', returns: 'dyn' },
      { name: 'sign', args: '(${1:x})', doc: '-1, 0 or 1 by the sign of the number.', returns: 'dyn' },
      { name: 'sqrt', args: '(${1:x})', doc: 'Square root.', returns: 'double' },
      { name: 'isNaN', args: '(${1:x})', doc: 'True if the double is NaN.', returns: 'bool' },
      { name: 'isInf', args: '(${1:x})', doc: 'True if the double is infinite.', returns: 'bool' },
      { name: 'isFinite', args: '(${1:x})', doc: 'True if the double is finite.', returns: 'bool' },
      { name: 'bitAnd', args: '(${1:a}, ${2:b})', doc: 'Bitwise AND.', returns: 'int' },
      { name: 'bitOr', args: '(${1:a}, ${2:b})', doc: 'Bitwise OR.', returns: 'int' },
      { name: 'bitXor', args: '(${1:a}, ${2:b})', doc: 'Bitwise XOR.', returns: 'int' },
      { name: 'bitNot', args: '(${1:a})', doc: 'Bitwise NOT.', returns: 'int' },
      { name: 'bitShiftLeft', args: '(${1:a}, ${2:n})', doc: 'Shift left by n bits.', returns: 'int' },
      { name: 'bitShiftRight', args: '(${1:a}, ${2:n})', doc: 'Shift right by n bits.', returns: 'int' },
    ],
  },
  base64: {
    doc: 'Base64 encoding (cel-go encoders extension).',
    functions: [
      { name: 'encode', args: '(bytes(${1:value}))', doc: 'Base64-encode bytes: `base64.encode(bytes(s))`.', returns: 'string' },
      { name: 'decode', args: '(${1:value})', doc: 'Decode base64 to bytes; wrap in string() for text.', returns: 'bytes' },
    ],
  },
  lists: {
    doc: 'List functions (cel-go lists extension).',
    functions: [{ name: 'range', args: '(${1:n})', doc: 'The integers 0 to n-1 (at most 10,000 in OpenChoreo).', returns: 'list<int>' }],
  },
  sets: {
    doc: 'Set functions over lists (cel-go sets extension).',
    functions: [
      { name: 'contains', args: '(${1:list}, ${2:sublist})', doc: 'True if the first list contains every element of the second.', returns: 'bool' },
      { name: 'equivalent', args: '(${1:a}, ${2:b})', doc: 'True if both lists hold the same set of elements.', returns: 'bool' },
      { name: 'intersects', args: '(${1:a}, ${2:b})', doc: 'True if the lists share an element.', returns: 'bool' },
    ],
  },
  optional: {
    doc: 'Optional values (cel-go optional types).',
    functions: [
      { name: 'of', args: '(${1:value})', doc: 'An optional holding the value.', returns: 'optional' },
      { name: 'ofNonZeroValue', args: '(${1:value})', doc: 'An optional holding the value, or none for a zero value.', returns: 'optional' },
      { name: 'none', args: '()', doc: 'An empty optional.', returns: 'optional' },
    ],
  },
  strings: {
    doc: 'String functions (cel-go strings extension).',
    functions: [{ name: 'quote', args: '(${1:value})', doc: 'Quote a string for safe printing.', returns: 'string' }],
  },
};

export const KEYWORDS = ['true', 'false', 'null', 'in'];

/** Labels OpenChoreo sets on rendered resources (metadata.labels, metadata.podSelectors). */
export const PLATFORM_LABELS = [
  'openchoreo.dev/namespace',
  'openchoreo.dev/project',
  'openchoreo.dev/component',
  'openchoreo.dev/environment',
  'openchoreo.dev/component-uid',
  'openchoreo.dev/project-uid',
  'openchoreo.dev/environment-uid',
];
