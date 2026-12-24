# Tools

A collection of small, independent tools. Each one lives in its own folder.

| Tool | What it does |
|------|--------------|
| [social-fetcher](social-fetcher/) | Chrome extension and local backend: download and transcribe videos from social sites |
| [audio-downloader](audio-downloader/) | Chrome extension: find audio files on the current page and download them |
| [teleprompter](teleprompter/) | Next.js web app: paste a script and read it as it scrolls, moving back or ahead at any time, with a second device as a remote |
| [mac_video_compressor](mac_video_compressor/) | macOS Finder action: compress large videos, with a progress window |

## Adding a tool

1. Create a folder at the repo root, named in `kebab-case`.
2. Keep everything the tool needs inside it, including its own `README.md`.
3. Add a row to the table above.

Tools do not import from each other.

## License

[MIT](LICENSE)
