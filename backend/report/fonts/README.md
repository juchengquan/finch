# Noto Sans SC (variable)

The PDF report's text font, read at runtime by `backend/report/font.ts` and
subset per document with fontkit.

- Upstream: <https://github.com/notofonts/noto-cjk> (Google Fonts mirror:
  <https://github.com/google/fonts/tree/main/ofl/notosanssc>)
- fontRevision: 2.004 (`Version 2.004-H2;hotconv 1.0.118;makeotfexe 2.5.65603`)
- Variable axis: `wght` 100-900; the default instance is Thin, so the report
  asks for 400 (regular) and 700 (bold) explicitly.
- sha256 of `NotoSansSC.ttf`:
  `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da`
- License: SIL Open Font License 1.1, see `OFL.txt`.

The full font is committed so runtime subsetting keeps every name printable
and builds stay reproducible offline; each generated PDF embeds only the
glyphs it actually draws.
