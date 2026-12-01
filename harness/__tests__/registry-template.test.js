/**
 * registry-template.test.js — JSON argument templates and bind rules (the tool-map translation core).
 */

import { fillTemplate, parsePlaceholders, resolveBind, fillPattern, escapeRegExp, TemplateError } from '../registry/template.js';

describe('fillTemplate', () => {
  test('an exact placeholder keeps the JSON type of its value', () => {
    expect(fillTemplate({ a: '{{n}}', b: '{{t}}', c: '{{flag}}' }, { n: 5, t: 'x', flag: true })).toEqual({ a: 5, b: 'x', c: true });
  });

  test('the int filter turns digits into an integer', () => {
    expect(fillTemplate({ node_id: '{{bind.node|int}}' }, { 'bind.node': '132' })).toEqual({ node_id: 132 });
  });

  test('the int filter rejects a non-integer, naming the placeholder', () => {
    expect(() => fillTemplate({ node_id: '{{bind.node|int}}' }, { 'bind.node': 'abc' })).toThrow(/bind\.node\|int.*not an integer/);
    expect(() => fillTemplate({ n: '{{x|int}}' }, { x: '1.5' })).toThrow(TemplateError);
  });

  test('an embedded placeholder is substituted as text', () => {
    expect(fillTemplate({ target: 'text={{target}}', element: '{{field}} input' }, { target: 'Submit order', field: 'custname' }))
      .toEqual({ target: 'text=Submit order', element: 'custname input' });
  });

  test('a filter inside a longer string is rejected', () => {
    expect(() => fillTemplate({ a: 'id-{{x|int}}' }, { x: 1 })).toThrow(/whole value/);
  });

  test('a missing value names the placeholder', () => {
    expect(() => fillTemplate({ a: '{{nope}}' }, {})).toThrow(/no value for placeholder \{\{nope\}\}/);
  });

  test('does not mutate the template, and recurses into arrays and objects', () => {
    const tpl = { list: ['{{a}}', { deep: '{{b}}' }], n: 1, s: 'plain' };
    const copy = JSON.parse(JSON.stringify(tpl));
    expect(fillTemplate(tpl, { a: 'A', b: 'B' })).toEqual({ list: ['A', { deep: 'B' }], n: 1, s: 'plain' });
    expect(tpl).toEqual(copy);
  });

  test('keeps key order, because token counts depend on the serialised arguments', () => {
    expect(JSON.stringify(fillTemplate({ node_id: '{{bind.node|int}}', text: '{{text}}' }, { 'bind.node': '9', text: 'hi' }))).toBe('{"node_id":9,"text":"hi"}');
  });
});

describe('parsePlaceholders', () => {
  test('lists names, filters and whether the placeholder is the whole value', () => {
    expect(parsePlaceholders({ a: '{{x}}', b: 'p-{{y}}', c: '{{bind.n|int}}' })).toEqual([
      { name: 'x', filter: null, exact: true },
      { name: 'y', filter: null, exact: false },
      { name: 'bind.n', filter: 'int', exact: true },
    ]);
  });
});

describe('bind rules', () => {
  const read = "root\n  [109] input INPUT_TEXT name='custname' label='Customer name:'\n  [112] input INPUT_TELEPHONE name='custtel'\n  [147] input BUTTON_SUBMIT name=''";

  test('captures group 1 from the last read output', () => {
    expect(resolveBind('node', { from: 'read', pattern: "\\[(\\d+)\\] input \\w+ name='{{field}}'" }, { field: 'custtel' }, read)).toBe('112');
    expect(resolveBind('node', { from: 'read', pattern: '\\[(\\d+)\\] input BUTTON_SUBMIT' }, {}, read)).toBe('147');
  });

  test('regex-escapes values substituted into the pattern', () => {
    expect(fillPattern('a{{x}}b', { x: 'c.d*' })).toBe('ac\\.d\\*b');
    expect(escapeRegExp('[1]')).toBe('\\[1\\]');
    expect(() => resolveBind('n', { from: 'read', pattern: "name='{{field}}'\\s*(\\d+)" }, { field: '.*' }, "name='abc' 5")).toThrow(/found no match/);
  });

  test('no match fails with a specific reason', () => {
    expect(() => resolveBind('node', { from: 'read', pattern: "\\[(\\d+)\\] input \\w+ name='{{field}}'" }, { field: 'missing' }, read))
      .toThrow(/bind "node" found no match in the last read output \(field="missing"\)/);
  });

  test('only "read" is a supported source', () => {
    expect(() => resolveBind('n', { from: 'elsewhere', pattern: '(x)' }, {}, 'x')).toThrow(/only from "read"/);
  });
});
