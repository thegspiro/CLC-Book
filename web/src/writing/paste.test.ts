import { expect, test, vi } from "vitest";
import { cleanHtml } from "./paste";

// As Word puts it on the clipboard: styles, comments, and lists that are not lists.
const word = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><title>Draft</title>
<style><!-- p.MsoNormal {margin:0cm; font-family:"Calibri"} --></style>
<xml><w:WordDocument></w:WordDocument></xml></head><body lang=EN-US style='tab-interval:36.0pt'><!--StartFragment-->
<h1 style='mso-list:none'><b><span style='font-size:16pt'>The first
gathering</span></b><o:p></o:p></h1>
<p class=MsoNormal style='margin:0'>They met on a <b style='mso-bidi-font-weight:normal'>wet</b> <i>Sunday</i>,
and <span style='font-weight:bold;color:red'>nobody</span> <u>left</u>.<o:p></o:p></p>
<p class=MsoNormal><o:p>&nbsp;</o:p></p>
<h2>Songs</h2>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol;mso-list:Ignore'>·<span style='font:7pt "Times New Roman"'>&nbsp;&nbsp; </span></span><![endif]>A piano<o:p></o:p></p>
<p class=MsoListParagraphCxSpMiddle style='text-indent:-18pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>o<span>&nbsp; </span></span><![endif]>Out of tune</p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>·<span>&nbsp; </span></span><![endif]>Chairs</p>
<p class=MsoListParagraph style='mso-list:l1 level1 lfo2'><![if !supportLists]><span style='mso-list:Ignore'>1.<span>&nbsp; </span></span><![endif]>Sweep</p>
<p class=MsoQuote>We were cold.</p>
<table class=MsoTableGrid><tr><td><p class=MsoNormal>Year</p></td><td><p class=MsoNormal>People</p></td></tr></table>
<p class=MsoNormal><img width=10 src="file:///C:/x.png">After <a href="https://example.org">the link</a></p>
<!--EndFragment--></body></html>`;

test("Word: words, bold, italic, headings, lists, and quotes, and nothing else", () => {
  expect(cleanHtml(word)).toBe(
    [
      '<h2 data-level="1">The first gathering</h2>',
      "<p>They met on a <strong>wet</strong> <em>Sunday</em>, and <strong>nobody</strong> left.</p>",
      '<h3 data-level="2">Songs</h3>',
      "<ul><li><p>A piano</p><ul><li><p>Out of tune</p></li></ul></li><li><p>Chairs</p></li></ul>",
      "<ol><li><p>Sweep</p></li></ol>",
      "<blockquote><p>We were cold.</p></blockquote>",
      "<p>Year</p><p>People</p>",
      "<p>After the link</p>",
    ].join(""),
  );
});

test.each([
  ["words within a line stay within it", "<span>one <b>two</b></span>", "one <strong>two</strong>"],
  [
    "Google Docs wraps everything in a b that is not bold",
    '<b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700">Bold</span><span style="font-weight:400;font-style:italic"> not</span></p></b>',
    "<p><strong>Bold</strong> <em>not</em></p>",
  ],
  [
    "the highest heading is a section, and all below it are topics",
    "<h3>One</h3><h5>Two</h5><h3>Three</h3>",
    '<h2 data-level="1">One</h2><h3 data-level="2">Two</h3><h2 data-level="1">Three</h2>',
  ],
  [
    "cells and lines of any kind are paragraphs",
    "<table><caption>Who</caption><tr><th>A</th><td>B<div>C</div></td></tr></table><div>D<p>E</p>F</div>",
    "<p>Who</p><p>A</p><p>B</p><p>C</p><p>D</p><p>E</p><p>F</p>",
  ],
  [
    "a list right in a list, as old pages have it",
    "<ul><li>One</li><ul><li>Two</li></ul></ul>",
    "<ul><li><p>One</p><ul><li><p>Two</p></li></ul></li></ul>",
  ],
  [
    "a heading, a quote, and a table in a list item are its paragraphs",
    "<ol><li><h2>One</h2><blockquote>Two</blockquote><table><tr><td>Three</td></tr></table></li></ol>",
    "<ol><li><p>One</p><p>Two</p><p>Three</p></li></ol>",
  ],
  [
    "a list item that begins with a list, or has no words",
    "<ul><li><ul><li>Deep</li></ul></li><li></li></ul>",
    "<ul><li><p></p><ul><li><p>Deep</p></li></ul></li></ul>",
  ],
  [
    "a list in a quote stands by itself",
    "<blockquote>One<ul><li>Two</li></ul>Three</blockquote>",
    "<blockquote><p>One</p></blockquote><ul><li><p>Two</p></li></ul><blockquote><p>Three</p></blockquote>",
  ],
  [
    "lines in pre and br",
    "<pre>one\ntwo  three</pre><p>a<br>b<br></p>",
    "<p>one<br>two  three</p><p>a<br>b</p>",
  ],
  [
    "no scripts, styles, pictures, forms, or things that are hidden",
    '<style>p{}</style><script>x()</script><p>Seen<svg><text>no</text></svg><img src="https://example.org/x" alt="no"></p><p style="display:none">no</p><template>no</template>',
    "<p>Seen</p>",
  ],
  [
    "Hebrew, Greek, and what looks like HTML",
    "<p>בְּרֵאשִׁית Ἐν &lt;b style=&quot;x&quot;&gt; a style='b'</p>",
    "<p>בְּרֵאשִׁית Ἐν &lt;b style=\"x\"&gt; a style='b'</p>",
  ],
  ["a rule is a scene break", "<p>a</p><hr><p>b</p>", "<p>a</p><hr><p>b</p>"],
  ["nothing", " <p> </p> ", ""],
])("%s", (_, given, expected) => {
  expect(cleanHtml(given)).toBe(expected);
});

test("Word: comments and what was deleted with changes tracked are not in the text", () => {
  // As Word puts them on the clipboard: a mark after the words, and the comments at the end.
  const html = `<body><p class=MsoNormal>It was <a style='mso-comment-reference:TA_1;mso-comment-date:20260301T0900'>cold
that</a><span class=MsoCommentReference><span style='font-size:8.0pt'><a class=msocomanchor id="_anchor_1"
onmouseover="msoCommentShow('_anchor_1','_com_1')" href="#_msocom_1" name="_msoanchor_1">[TA1]</a><span
style='mso-special-character:comment'>&nbsp;</span></span></span> winter. <del cite="mailto:T"
datetime="2026-03-01T09:00">twelve</del><ins cite="mailto:T" datetime="2026-03-01T09:00">eleven</ins> chairs<a
style='mso-footnote-id:ftn1' href="#_ftn1"><span class=MsoFootnoteReference>[1]</span></a></p>
<div style='mso-element:comment-list'><![if !supportAnnotations]><hr class=msocomoff align=left size=1 width="33%"><![endif]>
<div style='mso-element:comment'><div id="_com_1" class=msocomtxt><span style='mso-comment-author:T'></span>
<p class=MsoCommentText><span class=MsoCommentReference>&nbsp;<a class=msocomoff href="#_msoanchor_1">[TA1]</a></span>Check
this with the pastor</p></div></div></div></body>`;
  expect(cleanHtml(html)).toBe("<p>It was cold that winter. eleven chairs[1]</p>");
});

test("Word: the line above its footnotes is not a scene break, and theirs are words", () => {
  const html = `<body><p class=MsoNormal>Cold.<a style='mso-footnote-id:ftn1' href="#_ftn1">[1]</a></p><hr>
<p>Warm.</p><div style='mso-element:footnote-list'><![if !supportFootnotes]><br clear=all>
<hr align=left size=1 width="33%"><![endif]><div style='mso-element:footnote' id=ftn1><p
class=MsoFootnoteText>[1] A letter.</p></div></div></body>`;
  expect(cleanHtml(html)).toBe("<p>Cold.[1]</p><hr><p>Warm.</p><p>[1] A letter.</p>");
});

// Safari holds what is only parsed to the rules of the page, and complains of each style in it.
test("no style is left where the browser would apply it, and all are still read", () => {
  const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
  try {
    expect(cleanHtml(word)).toContain("<ul><li><p>A piano</p><ul><li><p>Out of tune</p>");
    const odd = `<p title="a > b" STYLE = "font-weight:bold">One</p><p class='x'
style='font-style:italic'>two</p><p/style=font-weight:700>and style="x" &lt;p style=y></p>`;
    expect(cleanHtml(odd)).toBe(
      '<p><strong>One</strong></p><p><em>two</em></p><p><strong>and style="x" &lt;p style=y&gt;</strong></p>',
    );
    // Quotes with no other half, as a browser reads them.
    const broken = `<p title="a"b" style="font-weight:bold">One</p><p title=it's style="font-weight:bold">
two "</p><p " = style='font-weight:bold'>three</p><br/><p title= style="x" style="font-weight:bold">four</p>`;
    expect(cleanHtml(broken)).toBe(
      '<p><strong>One</strong></p><p><strong>two "</strong></p><p>three</p><p><strong>four</strong></p>',
    );
    const styled = parse.mock.results.map(({ value }) =>
      (value as Document).querySelectorAll("[style]"),
    );
    expect(styled.map(({ length }) => length)).toEqual([0, 0, 0]);
  } finally {
    parse.mockRestore();
  }
});

test("a quote that is open in the styles of a page takes no words", () => {
  const page = `<style><b a="</style><p style="font-weight:bold">One</p><p>two</p>`;
  expect(cleanHtml(page)).toBe("<p><strong>One</strong></p><p>two</p>");
  const other = `<style><b a=""</style><p style="font-weight:bold">One</p><p>two</p>`;
  expect(cleanHtml(other)).toBe("<p><strong>One</strong></p><p>two</p>");
  // Nor does it change any.
  expect(cleanHtml(`<title><b a="</title><p>One" style="two"</p>`)).toBe('<p>One" style="two"</p>');
});

test("a quote that never ends takes no long time", () => {
  const start = performance.now();
  cleanHtml(`<p title='it>word</p>`.repeat(20_001));
  cleanHtml('<p a="'.repeat(20_001));
  cleanHtml("<p ".repeat(50_000));
  cleanHtml("<p a = ".repeat(50_000));
  cleanHtml(`<p ${"/ ".repeat(50_000)}`);
  expect(performance.now() - start).toBeLessThan(5_000);
});
