# yt-dlp (https://github.com/yt-dlp/yt-dlp) for the study section: prints the
# English transcript of one YouTube video. Subtitles only, the video is never
# downloaded, so there is no ffmpeg. yt-dlp is pinned to an exact version; bump
# it here on purpose, YouTube changes often and old versions break.
# Build and run with `task study:transcript -- <video id or url>`.
# transcript.py is the entrypoint: it checks the argument, runs yt-dlp into a
# temp directory and prints `[mm:ss] text` lines. Exit codes: 2 not a YouTube
# video, 3 no English transcript, 4 yt-dlp failed.

FROM python:3.13-alpine
RUN pip install --no-cache-dir yt-dlp==2026.11.23 \
 && adduser -D -u 10001 ytdlp
COPY transcript.py /usr/local/bin/transcript.py
USER ytdlp
WORKDIR /home/ytdlp
ENTRYPOINT ["python", "/usr/local/bin/transcript.py"]
