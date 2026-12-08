import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createFileLoader } from '../dist/file-loader/loader.js';

const loader = createFileLoader({ platform: 'win32' });

test('Windows ODT and WordML extraction omits binary blobs, deleted revisions, field instructions and comments', async () => {
  const odt = zipSync({
    mimetype: strToU8('application/vnd.oasis.opendocument.text'),
    'content.xml': strToU8(
      [
        '<office:document-content',
        ' xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
        ' xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
        ' xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
        ' xmlns:dc="http://purl.org/dc/elements/1.1/">',
        '<office:body><office:text>',
        '<text:tracked-changes><text:changed-region><text:deletion><text:p>ODT_DELETED</text:p></text:deletion></text:changed-region></text:tracked-changes>',
        '<text:p>Visible<text:s text:c="1"/>',
        '<draw:frame><draw:image><office:binary-data>iVBORw0KGgoAAAANSUhEUgAAAAUA</office:binary-data></draw:image></draw:frame>',
        '<office:annotation><dc:creator>Author</dc:creator><text:p>Comment</text:p></office:annotation>',
        '<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Footnote</text:p></text:note-body></text:note>',
        'kept</text:p>',
        '</office:text></office:body></office:document-content>',
      ].join(''),
    ),
  });
  const odtLoaded = await loader.load({ name: 'sample.odt', bytes: odt });
  assert.ok(odtLoaded.kind === 'text' && !odtLoaded.failed, JSON.stringify(odtLoaded));
  assert.match(odtLoaded.text, /Visible kept/);
  for (const omitted of ['iVBORw0KGgo', 'Author', 'Comment', 'Footnote', 'ODT_DELETED']) {
    assert.doesNotMatch(odtLoaded.text, new RegExp(omitted));
  }

  const wordml = Buffer.from(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<?mso-application progid="Word.Document"?>',
      '<w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml"',
      ' xmlns:aml="http://schemas.microsoft.com/aml/2001/core"',
      ' xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage">',
      '<w:body><w:p>',
      '<w:r><w:t>Hello </w:t></w:r>',
      '<w:del><w:r><w:delText>DELETED </w:delText></w:r></w:del>',
      '<w:r><w:delText>STRAY_DEL </w:delText></w:r>',
      '<w:r><w:instrText>HYPERLINK "https://example.com" </w:instrText></w:r>',
      '<aml:annotation aml:id="1" aml:type="Word.Comment"><aml:content><w:p><w:r><w:t>ReviewNote</w:t></w:r></w:p></aml:content></aml:annotation>',
      '<w:pict><w:binData w:name="wordml://01.png">iVBORw0KGgoAAAANSUhEUgAAAAUA</w:binData></w:pict>',
      '<w:docOleData>OLEPAYLOADBASE64</w:docOleData>',
      '<pkg:binaryData>OPCBINARYBASE64</pkg:binaryData>',
      '<w:r><w:t>world</w:t></w:r>',
      '</w:p></w:body></w:wordDocument>',
    ].join(''),
    'utf8',
  );
  const wordmlLoaded = await loader.load({ name: 'sample.xml', bytes: wordml });
  assert.ok(wordmlLoaded.kind === 'text' && !wordmlLoaded.failed, JSON.stringify(wordmlLoaded));
  assert.match(wordmlLoaded.text, /Hello world/);
  for (const omitted of [
    'DELETED',
    'STRAY_DEL',
    'HYPERLINK',
    'ReviewNote',
    'iVBORw0KGgo',
    'OLEPAYLOADBASE64',
    'OPCBINARYBASE64',
  ]) {
    assert.doesNotMatch(wordmlLoaded.text, new RegExp(omitted));
  }
});

test('Windows RTF extraction decodes common ansicpg codepages and falls back safely on unknown ones', async () => {
  const cases: Array<{ label: string; rtf: string; expected: RegExp }> = [
    { label: 'ansicpg0', rtf: "{\\rtf1\\ansi\\ansicpg0\\deff0 Caf\\'e9\\par}", expected: /Café/ },
    {
      label: 'ansicpg10000 macintosh',
      rtf: "{\\rtf1\\ansi\\ansicpg10000\\deff0 Caf\\'8e\\par}",
      expected: /Café/,
    },
    {
      label: 'ansicpg20127 ascii',
      rtf: '{\\rtf1\\ansi\\ansicpg20127\\deff0 Plain ASCII\\par}',
      expected: /Plain ASCII/,
    },
    {
      label: 'ansicpg28591 iso-8859-1',
      rtf: "{\\rtf1\\ansi\\ansicpg28591\\deff0 Na\\'efve\\par}",
      expected: /Naïve/,
    },
    {
      label: 'ansicpg437 oem fallback',
      rtf: '{\\rtf1\\ansi\\ansicpg437\\deff0 OEM 437 text\\par}',
      expected: /OEM 437 text/,
    },
    {
      label: 'ansicpg850 oem fallback',
      rtf: '{\\rtf1\\ansi\\ansicpg850\\deff0 OEM 850 text\\par}',
      expected: /OEM 850 text/,
    },
    {
      label: 'ansicpg874 Thai',
      rtf: "{\\rtf1\\ansi\\ansicpg874\\deff0 \\'a1\\par}",
      expected: /ก/,
    },
    {
      label: 'ansicpg1251 Cyrillic',
      rtf: "{\\rtf1\\ansi\\ansicpg1251\\deff0 \\'cf\\'f0\\'e8\\'e2\\'e5\\'f2\\par}",
      expected: /Привет/,
    },
    {
      label: 'ansicpg65001 UTF-8',
      rtf: "{\\rtf1\\ansi\\ansicpg65001\\deff0 \\'e6\\'96\\'87\\par}",
      expected: /文/,
    },
    {
      label: 'unknown ansicpg99999 fallback',
      rtf: "{\\rtf1\\ansi\\ansicpg99999\\deff0 Fallback caf\\'e9\\par}",
      expected: /Fallback café/,
    },
    {
      label: 'bare ansicpg without digits fallback',
      rtf: '{\\rtf1\\ansi\\ansicpg \\deff0 Bare codepage\\par}',
      expected: /Bare codepage/,
    },
  ];

  for (const { label, rtf, expected } of cases) {
    const result = await loader.load({ name: 'note.rtf', bytes: Buffer.from(rtf, 'latin1') });
    assert.ok(result.kind === 'text' && !result.failed, `${label}: ${JSON.stringify(result)}`);
    assert.match(result.text, expected, label);
  }
});
