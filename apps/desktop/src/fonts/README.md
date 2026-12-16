# Bundled fonts

The desktop app never fetches a font at runtime (hc-1412). Every family a theme or
stylesheet names is either installed with the operating system or shipped in this
folder and declared with `@font-face` in `src/styles.css`.
`src/themes/bundled-fonts.test.tsx` holds the source to that, and
`scripts/assert-dist-built.mjs` checks the built renderer after every build for the
font CDN addresses listed in `scripts/font-cdns.json`.

## Adding a font

1. Take the font files, unmodified, from an official source pinned to a commit or a
   release: the font project's own releases, or the google/fonts repository.
2. Put them in this folder and declare each face with `@font-face` in
   `src/styles.css`, pointing at `./fonts/<file>`.
3. Copy the license text, unmodified, to `public/fonts/OFL-<Family>.txt` (the family
   name without spaces). Everything in `public/` is copied into the build output and
   packaged with the app.
4. Add a row for each file to the table below. The test fails when a font file here
   is not listed with its SHA-256, or a bundled family has no license text.

## Files

google/fonts files are taken from https://github.com/google/fonts at commit
`99c71a05dd6b9e1224bd42d3ecef52ad91f72f65`, byte-for-byte: each file's git blob id
matches the one that commit lists. Version is the font's name table entry (ID 5).

JetBrains Mono files are the project's own webfonts, taken byte-for-byte from
https://github.com/JetBrains/JetBrainsMono at commit
`19371302b95d218af43299bce79ddbddd0bc364d` (`fonts/webfonts/`); the three that were
already in the repository match that commit's blobs too. Their OS/2 weight class is
JetBrains' own value (436 for Medium, 558 for Bold), not the CSS weight:
`src/styles.css` declares them as 500 and 700.

| File                                 | Contents                  | Version | SHA-256                                                            | Source                                                   |
| ------------------------------------ | ------------------------- | ------- | ------------------------------------------------------------------ | -------------------------------------------------------- |
| `CourierPrime-Regular.ttf`           | Courier Prime 400         | 3.018   | `72f793376f8e2841656bf21d77a5de010f2929bd6956a22ee848ad0c7eb978af` | google/fonts `ofl/courierprime/CourierPrime-Regular.ttf` |
| `CourierPrime-Bold.ttf`              | Courier Prime 700         | 3.018   | `ff1f38786c849d1c41fa8e447960abdb2bd75fdfb0cfcdeb524fad65a5af3638` | google/fonts `ofl/courierprime/CourierPrime-Bold.ttf`    |
| `IBMPlexMono-Regular.ttf`            | IBM Plex Mono 400         | 2.3     | `6a3412f058c7d8dfd9170c41e85ade48e5156ecb89356110ca57a0a27734af46` | google/fonts `ofl/ibmplexmono/IBMPlexMono-Regular.ttf`   |
| `IBMPlexMono-Medium.ttf`             | IBM Plex Mono 500         | 2.3     | `a9b4c49bb299e05b5f6c481e7fb5e78943d2793249a0c8874ab574a2d1ea6755` | google/fonts `ofl/ibmplexmono/IBMPlexMono-Medium.ttf`    |
| `IBMPlexMono-Bold.ttf`               | IBM Plex Mono 700         | 2.3     | `ac27abd6450a64dd94467580a02fe6235156d5b92f2926ebbc8e7489df64e0be` | google/fonts `ofl/ibmplexmono/IBMPlexMono-Bold.ttf`      |
| `JetBrainsMono-Regular.woff2`        | JetBrains Mono 400        | 2.305   | `f1a7a03672cdd494ce0d5543fac6e4360fe22403c6de297fdc2e55a815f7baff` | in the repository since commit 6e41ca956b                |
| `JetBrainsMono-Medium.woff2`         | JetBrains Mono 500        | 2.305   | `fe1c9099e3ea4123a6216d8a4a31970a2cfc6e9d80056da165012f406c83e219` | JetBrains/JetBrainsMono `fonts/webfonts/` (see above)    |
| `JetBrainsMono-Bold.woff2`           | JetBrains Mono 700        | 2.305   | `08863c7964612257a90bd821e3127dc5ccb0b5046f881673a1ade5809eb21d0f` | in the repository since commit 6e41ca956b                |
| `JetBrainsMono-Italic.woff2`         | JetBrains Mono 400 italic | 2.305   | `9f158b85eca345daeee01dfffa602709a905ea08b0cc60dbf6153cbbd97da08f` | in the repository since commit 6e41ca956b                |
| `public/fonts/OFL-CourierPrime.txt`  | Courier Prime license     | OFL 1.1 | `9a755af092b494944c99f471be6fddd19b006a448fefdc4717e4ee0aa09a97b0` | google/fonts `ofl/courierprime/OFL.txt`                  |
| `public/fonts/OFL-IBMPlexMono.txt`   | IBM Plex Mono license     | OFL 1.1 | `7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da` | google/fonts `ofl/ibmplexmono/OFL.txt`                   |
| `public/fonts/OFL-JetBrainsMono.txt` | JetBrains Mono license    | OFL 1.1 | `b2fe5e8987594e9ffd1d2ca52a2f5d73eb8335243893c5d6254b5ad69269591d` | google/fonts `ofl/jetbrainsmono/OFL.txt`                 |

## Licenses

| Family         | License                   | Copyright                               | Reserved Font Name |
| -------------- | ------------------------- | --------------------------------------- | ------------------ |
| Courier Prime  | SIL Open Font License 1.1 | 2015 The Courier Prime Project Authors  | none               |
| IBM Plex Mono  | SIL Open Font License 1.1 | 2017 IBM Corp.                          | "Plex"             |
| JetBrains Mono | SIL Open Font License 1.1 | 2020 The JetBrains Mono Project Authors | none               |

Checked for each family: the license entries of the font's name table (IDs 13 and 14)
name the SIL Open Font License 1.1; the license text is the OFL 1.1 (the three copies
differ only in line wrapping and the form of the FAQ link) and names the same copyright
holder and year as the name table (ID 0). The fonts are unmodified, so they keep their
names, the Reserved Font Name included, as the OFL allows, and they ship inside the app
together with their license texts, which the OFL permits for fonts bundled with
software. The license texts keep their published bytes: `.gitattributes` marks them
`-text`, since one copy uses CRLF line endings.
