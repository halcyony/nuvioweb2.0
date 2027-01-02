# Original multi-audio fixtures

These are short (6 s, 320x180, 10 fps) files with one video track and one or more audio tracks. Everything in them is synthesised by [the generator](../../../../scripts/generate-multi-audio-media.py): the picture is a moving bar and a binary frame counter drawn with numpy, and each audio track is a plain sine tone at its own pitch, so a test can tell which track is playing:

| File | Video | Audio tracks (tone, language, title) |
|---|---|---|
| `multi-audio.mp4` | H.264 High, B-frames, moov at the end | AAC 440 Hz `eng` "English"; Opus 880 Hz `fra` "Français"; AC-3 660 Hz `deu` "Deutsch AC-3" |
| `multi-audio.mkv` | H.264 High, B-frames | same three tracks as the MP4 |
| `multi-audio.webm` | VP9 | Opus 440 Hz `eng` "English"; Opus 880 Hz `fra` "Français" |
| `eac3-surround.mkv` | H.264 High, B-frames | AAC 440 Hz `eng` "English"; E-AC-3 5.1 (side) `spa` "Español E-AC-3 5.1" with a 550 Hz tone in the centre channel only and the other five channels silent |
| `ac3-first.mp4` | H.264 High, B-frames | AC-3 660 Hz `deu` "Deutsch AC-3" (first, default); AAC 440 Hz `eng` "English" |
| `ac3-only.mkv` | H.264 High, B-frames | AC-3 660 Hz `deu` "Deutsch AC-3" only |
| `dts-truehd.mkv` | the picture of `ac3-only.mkv` | TrueHD 5.1 `eng` with a 550 Hz tone in the centre channel only (first, default); DTS 5.1 `fra` with 770 Hz in the centre channel only |
| `truehd-first.mkv` | the picture of `ac3-only.mkv` | TrueHD 5.1 `eng`, 550 Hz in the centre (first, default); AAC stereo `eng` 770 Hz |
| `long-gaps.mkv` | H.264 High 160x90, 12 fps, 60 s, a key picture only at 0, 1.25, 11.5, 13, 24, 34.5, 45 and 55 s, as re-encoded films have them | AAC 440 Hz `eng`; AAC 880 Hz `fra` |
| `subtitles.mkv` | H.264 High, B-frames | AAC 440 Hz `eng` "English"; subtitles: SRT `eng` "English" ("English line 0" to "English line 5") and ASS `spa` "Español" ("Línea N en español", in italics), one line per second, indexed in the Cues by FFmpeg |
| `picture-subtitles.mkv` | the picture of `subtitles.mkv` | AAC 440 Hz `eng`; PGS `spa` and `eng`: a box at the bottom from 0.5 to 2.5 s, one at the top and one at the bottom from 3 to 5 s |

These files are dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). No third-party film, music, artwork or stream is used. Generator source follows the repository license.

Regenerate with Python and PyAV (FFmpeg bindings), no network needed after install:

```bash
python -m venv .venv && .venv/bin/pip install av==18.1.0 numpy
.venv/bin/python scripts/generate-multi-audio-media.py            # all files
.venv/bin/python scripts/generate-multi-audio-media.py ac3-only.mkv  # only the named ones
```

`dts-truehd.mkv` and `truehd-first.mkv` were made with the ffmpeg command line instead (encoders `truehd` and `dca`, `-strict -2`), from `ac3-only.mkv` and its `sine` source:

```bash
ffmpeg -i ac3-only.mkv -f lavfi -i "sine=f=550:d=6:r=48000,volume=3.2" -f lavfi -i "sine=f=770:d=6:r=48000,volume=3.2" \
  -filter_complex "[1:a]pan=5.1(side)|FC=c0,aformat=sample_fmts=s32[a];[2:a]pan=5.1(side)|FC=c0,aformat=sample_fmts=s32[b]" \
  -map 0:v -map "[a]" -map "[b]" -c:v copy -c:a:0 truehd -c:a:1 dca -b:a:1 768k -strict -2 dts-truehd.mkv
```

`long-gaps.mkv` comes from the ffmpeg command line too: `testsrc2=s=160x90:r=12:d=60` with two `sine` sources, `-c:v libx264 -profile:v high -pix_fmt yuv420p -preset veryfast -crf 40 -g 1000 -sc_threshold 0 -force_key_frames "0,1.25,11.5,13,24,34.5,45,55" -c:a aac -b:a 48k`.

`picture-subtitles.mkv`: `node scripts/make-picture-subtitles.mjs a.sup`, then `ffmpeg -i subtitles.mkv -i a.sup -map 0:v -map 0:a:0 -map 1 -map 1 -c copy -metadata:s:s:0 language=spa -metadata:s:s:1 language=eng picture-subtitles.mkv`.

Encoder output differs between FFmpeg builds, and Matroska files get a new random segment UID on every run, so CI uses the committed files. When adding a file, generate only that file by name, so the existing ones and their provenance entries stay as committed. [provenance.json](provenance.json) records the PyAV/libavformat versions, sizes and SHA-256 hashes.
