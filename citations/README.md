# Citations

Turns sources and footnotes into text in the style of the _Chicago Manual of Style_, notes and
bibliography, 18th or 17th edition. The browser imports `src/index.ts`. The server runs `src/cli.ts`
with Node, by way of `server/clcbook/sources/formatter.py`. So the screen and the PDF cannot disagree.

`citeproc` does the work. What is changed in it and in the style is in `src/engine.ts`, with the
reasons. Nothing here is compiled: Node and Vite read the TypeScript as it is.

## Working on it

```sh
npm ci
npm test
npm run lint && npm run format:check && npm run typecheck
```

`web/` needs `npm ci` here too, before it is built or tested.

## What is slow

`citeproc` compares each source with every other that has the same short form and other names. Most
of the comparing is avoided (`getAmbiguousCite` in `src/engine.ts`), but not where many different
people have the same family name and wrote works with the same title, or with none. With 150 of these
the first footnote takes about four seconds, and later ones no longer than usual. No real list of sources is like that.

## The style files

`styles/` holds these files exactly as published, from the `master` branch of
<https://github.com/citation-style-language>:

| File                                          | From                                                   |
| --------------------------------------------- | ------------------------------------------------------ |
| `chicago-notes-bibliography.csl`              | `styles/chicago-notes-bibliography.csl` (18th edition) |
| `chicago-notes-bibliography-17th-edition.csl` | `styles/chicago-notes-bibliography-17th-edition.csl`   |
| `locales-en-US.xml`                           | `locales/locales-en-US.xml`                            |

The `.json` file beside each is made from it by `styles/build.ts`, and is what the formatter reads.

To bring in newer ones:

1. Replace the three files. The addresses begin with
   `https://raw.githubusercontent.com/citation-style-language/styles/master/` and
   `https://raw.githubusercontent.com/citation-style-language/locales/master/`.
2. Run `npm run styles`.
3. Run `npm test`. A test that fails shows what would print differently. One of them compares our
   rule for what the bibliography leaves out with the one in the styles.

## Licenses

- `citeproc` (citeproc-js, by Frank Bennett) is under the CPAL-1.0 or the AGPL-1.0, as you choose.
  It is installed by npm, unchanged, and its license is in `node_modules/citeproc/LICENSE`.
- The styles and the locale, and the `.json` files made from them, are under the
  [Creative Commons Attribution-ShareAlike 3.0 License](https://creativecommons.org/licenses/by-sa/3.0/).
  Their authors are named in each file.
