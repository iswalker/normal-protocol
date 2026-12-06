# Fonts (self-hosted)

IBM Plex Sans (one variable file per subset, weights 400-600) and IBM Plex Mono (400 / 500 / 600), Latin and Latin-ext, as woff2.
Licence: SIL Open Font Licence 1.1 (`OFL.txt`, copyright IBM Corp.) -- free to ship with the app.

- Declared in `css/fonts.css`; the browser downloads a file only when a character in its `unicode-range` is on the page.
- Served with `Cache-Control: ... immutable` for a year (`functions/_middleware.js`): **a changed font file must get a NEW file name**
  (and its `url()` in `css/fonts.css` updated), never be overwritten.
- Source: the woff2 files Google Fonts serves for `family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600`
  (fonts.gstatic.com, v23), the `latin` and `latin-ext` blocks of that stylesheet. Plex Sans's three weights are the same variable file there.
