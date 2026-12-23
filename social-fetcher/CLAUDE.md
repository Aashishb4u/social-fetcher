# Social Fetcher: instructions for an AI agent

When the user gives you this repository and asks you to install or set it up, do exactly this.

## Install (macOS or Linux)

1. Clone the repo if you are not already inside it, then `cd` into its `social-fetcher/` folder. All paths below are relative to that folder.
2. Run `./install.sh`. It is safe to run twice. It will:
   - check for Python 3.10-3.13, FFmpeg and Deno, and install what is missing (Homebrew on macOS),
   - create `backend/.venv` and install `backend/requirements.txt`,
   - start the backend on `127.0.0.1:8765` as a background service that restarts after login,
   - wait for `GET /health` to answer.
3. If the script prints `MISSING: ...`, run the command it shows (it may need `sudo` or Homebrew from https://brew.sh;
   ask the user before using `sudo`), then run `./install.sh` again.
4. Confirm with `./install.sh --status`. It must print `Backend is running`.
5. Tell the user the one step you cannot do: load the extension in Chrome.
   Chrome does not allow loading an unpacked extension from outside the browser. Say:
   - open `chrome://extensions`, turn on **Developer mode**,
   - click **Load unpacked** and pick the `extension/` folder (give the full path),
   - open Instagram, X, LinkedIn, Pinterest or YouTube and hover a video.

Notes to pass on:
- The first transcription downloads the Whisper model (about 1.6 GB). To get a smaller, faster model,
  run `SF_WHISPER_MODEL=small ./install.sh`. To download it up front, add `--prefetch-model`.
- Everything runs locally by default. Nothing is uploaded unless the user pastes a Gemini key in the side panel
  (optional, for more accurate transcripts; it then sends the audio of transcribed videos to Google). Never ask for or handle that key yourself.
- Only use it for videos the user owns or may save. DRM-protected and private videos are refused on purpose.

## Operate

| Task | Command |
|------|---------|
| Is it running? | `./install.sh --status` |
| Restart after an update | `git pull && ./install.sh` |
| Server log (macOS) | `tail -n 50 ~/Library/Logs/social-fetcher.log` |
| Stop and remove the background service | `./install.sh --uninstall` |
| Run in the foreground instead | `backend/run.sh` |
| Tests | `cd backend && .venv/bin/python -m pytest -q tests` |

## Troubleshooting

- **Port 8765 busy**: another program uses it. The installer only stops its own earlier server, never other programs.
  Find it with `lsof -i :8765`.
- **Extension says "Backend is not running"**: run `./install.sh --status`, then `./install.sh`.
- **Python 3.14+ only**: the install script looks for 3.13 down to 3.10 and installs 3.13 with Homebrew on macOS.
- **YouTube fails**: make sure `deno --version` works, then rerun `./install.sh`.
- **Windows**: not supported natively. Use WSL, or run the backend by hand from `backend/` and load the extension in Chrome.
