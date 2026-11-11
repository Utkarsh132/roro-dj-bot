import { strict as assert } from 'node:assert'
import { renderToStaticMarkup } from 'react-dom/server'
import { AnswerText } from '../src/AnswerText'

const text = '<script>window.bad=1</script> $\\text{<img src=x onerror=bad()>}$'
const html = renderToStaticMarkup(<AnswerText text={text} />)
assert(!html.includes('<script') && !html.includes('<img'))
assert(html.includes('&lt;script&gt;'))
assert.equal(text, '<script>window.bad=1</script> $\\text{<img src=x onerror=bad()>}$')
assert(renderToStaticMarkup(<AnswerText text={'User literal \\flat'} notation={false} />).includes('\\flat'))
console.log('PASS: Actual legacy React AnswerText escapes malicious content, preserves input and supports literal notation.')

// Proposed assertions appended to each maintained client's existing rendering
// harness. Native verification redirects the primary suite to native sources.
const pipePlan = [
  'Opening notes.', '',
  '| Time | Mood | Move |',
  '| --- | :---: | ---: |',
  '| 0–4 | **Warm** | C\\flat, $\\frac{3}{4}$ |',
  '| 4–8 | | Crossfade |', '',
  '- **Finish** with space.',
].join('\n');
const pipeOriginal = pipePlan;
const renderTable = (value: string) => renderToStaticMarkup(<AnswerText text={value} allowTables />);
const tableText = (markup: string) => markup.replace(/<[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
const pipeHtml = renderTable(pipePlan);
assert.equal((pipeHtml.match(/<table\b/g) || []).length, 1);
assert.equal((pipeHtml.match(/<thead\b/g) || []).length, 1);
assert.equal((pipeHtml.match(/<tbody\b/g) || []).length, 1);
assert.equal((pipeHtml.match(/<th\b[^>]*scope="col"/g) || []).length, 3);
assert.equal((pipeHtml.match(/<td\b/g) || []).length, 6);
assert(pipeHtml.includes('role="region"') && pipeHtml.includes('tabindex="0"'));
assert(pipeHtml.includes('aria-label="Scrollable answer table"') && pipeHtml.includes('<caption'));
assert(pipeHtml.includes('text-align:center') && pipeHtml.includes('text-align:right'));
assert(pipeHtml.includes('<strong>Warm</strong>') && tableText(pipeHtml).includes('C♭, 3/4'));
assert(tableText(pipeHtml).includes('Opening notes.') && tableText(pipeHtml).includes('Finish'));
assert(pipeHtml.includes('role="listitem"'), 'ordinary lists after tables retain their semantics');
assert(!tableText(pipeHtml).includes('| --- |'), 'recognized separator syntax is presentation only');
assert.equal(pipePlan, pipeOriginal, 'rendering must not mutate the answer');

const noOuter = renderTable('Time | Action\n--- | ---\n0–4 | Mix');
assert.equal((noOuter.match(/<table\b/g) || []).length, 1);
assert(tableText(noOuter).includes('0–4') && tableText(noOuter).includes('Mix'));

const protectedPipes = renderTable('| Item | Detail |\n| --- | --- |\n| `kick|bass` | Snare \\| clap |\n| `a\\|b` | https://example.test/a|b |');
assert.equal((protectedPipes.match(/<td\b/g) || []).length, 4);
assert(tableText(protectedPipes).includes('`kick|bass`'));
assert(tableText(protectedPipes).includes('Snare | clap'));
assert(tableText(protectedPipes).includes('`a\\|b`'), 'code delimiter escapes remain literal');
assert(tableText(protectedPipes).includes('https://example.test/a|b'));
assert(!/<a\b/.test(protectedPipes), 'URL text remains inert');

const renderedCellText = (markup: string) => [...markup.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)]
  .map(match => tableText(match[1]));
const oneSlash = ['| Left | Right |', '| --- | --- |', String.raw`| a\|b | c |`].join('\n');
const twoSlashes = ['| Left | Right |', '| --- | --- |', String.raw`| a\\|b |`].join('\n');
const threeSlashes = ['| Left | Right |', '| --- | --- |', String.raw`| a\\\|b | c |`].join('\n');
assert.deepEqual(renderedCellText(renderTable(oneSlash)), ['a|b', 'c']);
assert.deepEqual(renderedCellText(renderTable(twoSlashes)), [String.raw`a\\`, 'b'], 'an even escape run leaves a structural delimiter');
assert.deepEqual(renderedCellText(renderTable(threeSlashes)), [String.raw`a\\|b`, 'c'], 'only the delimiter escape is removed from an odd run');

const separatedTables = '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n| C | D |\n| --- | --- |\n| 3 | 4 |';
assert.equal((renderTable(separatedTables).match(/<table\b/g) || []).length, 2);
assert.deepEqual(renderedCellText(renderTable(separatedTables)), ['1', '2', '3', '4']);

for (const literal of [
  '| Heading | Value |\n| -- | --- |\n| A | B |',
  '| Heading | Value |\n| --- | --- |',
  '| Heading | Value |\n| --- |\n| A | B |',
  '| Heading | Value |\n| --- | --- |\n| A | B | C |',
  'Heading | Value\n--- | ---\nNo complete row',
  '```text\n| Heading | Value |\n| --- | --- |\n| A | B |\n```',
  '~~~\n| Heading | Value |\n| --- | --- |\n| A | B |',
]) {
  const markup = renderTable(literal);
  assert(!/<table\b/.test(markup), literal);
  assert.equal(tableText(markup), literal, 'unsupported/unfinished table content must remain intact');
}
const partialTail = '| Item | Action |\n| --- | --- |\n| A | Mix |\n| unfinished |\n| too | many | cells |\nEnd.';
const partialHtml = renderTable(partialTail);
assert.equal((partialHtml.match(/<table\b/g) || []).length, 1);
assert(tableText(partialHtml).includes('| unfinished |\n| too | many | cells |\nEnd.'), 'malformed rows after valid rows are not swallowed');

const maliciousCells = '| Label | Value |\n| --- | --- |\n| <script>bad()</script> | <img src=x onerror=bad()> [unsafe](javascript:bad()) |';
const maliciousTable = renderTable(maliciousCells);
assert(/<table\b/.test(maliciousTable));
assert(!/<(?:script|img|a)\b/.test(maliciousTable));
assert(maliciousTable.includes('&lt;script&gt;') && maliciousTable.includes('&lt;img'));
assert(tableText(maliciousTable).includes('[unsafe](javascript:bad())'));

const literalTable = '| Label | Value |\n| --- | --- |\n| A | B |';
for (const wrapped of [
  <p key="paragraph"><AnswerText text={literalTable} /></p>,
  <strong key="strong"><AnswerText text={literalTable} /></strong>,
  <a key="link" href="https://example.test"><AnswerText text={literalTable} /></a>,
  <span key="cell" role="cell"><AnswerText text={literalTable} /></span>,
]) {
  const markup = renderToStaticMarkup(wrapped);
  assert(!/<(?:table|thead|tbody|tr|th|td|div)\b/.test(markup), 'inline source/evidence callers must not gain block tables');
  assert.equal(tableText(markup), literalTable);
}
const userTable = renderToStaticMarkup(<AnswerText text={literalTable} notation={false} allowTables />);
assert(!/<table\b/.test(userTable));
assert.equal(tableText(userTable), literalTable, 'user text remains literal even with accidental opt-in');

for (let length = 0; length <= pipePlan.length; length++) {
  const prefix = pipePlan.slice(0, length);
  assert.doesNotThrow(() => renderTable(prefix), `stream prefix ${length}`);
  assert.equal(prefix, pipePlan.slice(0, length));
}
const headerPrefix = '| Item | Action |\n| --- | --- |\n';
for (let length = 0; length <= headerPrefix.length; length++) {
  const prefix = headerPrefix.slice(0, length);
  assert.equal(tableText(renderTable(prefix)), prefix, 'unfinished header/separator prefixes retain all visible text');
}
const completedRows = headerPrefix + '| A | Mix |\n';
const unfinishedRow = '| unfinished |';
for (let length = 0; length <= unfinishedRow.length; length++) {
  const tail = unfinishedRow.slice(0, length);
  assert(tableText(renderTable(completedRows + tail)).endsWith(tail), 'incomplete streamed row text is not discarded beside a completed table');
}
console.log('PASS: opted-in accessible tables, alignment/empty cells, inert content, protected/escaped pipes, literal inline/user modes, preserved malformed rows and streamed prefixes.');
