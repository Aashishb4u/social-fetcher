# Mac Video Compressor

Right-click a video in Finder and get a much smaller copy, with a progress window and a Stop button.
Made for large QuickTime screen recordings.

In one test a 63.0 MB screen recording became 4.6 MB. An iPhone video went from 62.8 MB to 22.2 MB.
Your results depend on the video.

## Install

1. Download or clone this repository.
2. Open Terminal, type `bash ` (with a space), drag `install.sh` into the window and press Return.

Or, from this folder:

```bash
bash install.sh
```

The script installs what is missing:

- **ffmpeg**, through Homebrew.
- **Homebrew**, if you do not have it. This runs Homebrew's official installer from
  [brew.sh](https://brew.sh), which asks for your Mac password and needs an administrator account.
- The **Compress Video** app (`~/Applications`) and the Finder **Quick Action** (`~/Library/Services`).

Run it again at any time to reinstall or update. It replaces the earlier copy.

## Use

Right-click one or more videos in Finder, then choose **Quick Actions > Compress video**.

- The result is saved as `name_small.mov` next to the original.
- The original is never changed, and an existing file is never overwritten.
- **Stop** cancels and removes the unfinished file.

## If something goes wrong

| Problem | Fix |
|---------|-----|
| "Compress video" is not in the menu | Right-click a video, choose **Quick Actions > Customize...** and turn it on |
| macOS asks for access to a folder | Click **Allow** |
| "Could not compress" | The message shows ffmpeg's last error. Run `bash install.sh` again |

## Uninstall

```bash
rm -rf ~/Applications/"Compress Video.app" ~/Library/Services/"Compress video.workflow"
```

This leaves Homebrew and ffmpeg installed.

## Change the quality

In `compress.sh`, change `-crf 24`. A lower number (for example `20`) means better quality and a bigger file.
Then run `bash install.sh` again.

## Files

| File | Job |
|------|-----|
| `install.sh` | Installs everything |
| `compress.sh` | Runs ffmpeg for one video |
| `app.applescript` | Progress window and Stop button |
| `Compress video.workflow` | Finder right-click entry |
| `test.sh` | Self-check: `bash test.sh` (needs ffmpeg) |
