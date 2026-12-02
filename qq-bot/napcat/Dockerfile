FROM mlikiowa/napcat-docker@sha256:a6a4828778d3badfbc11316e4b0e09859b3309210329d19a9a6930e62540a8a0

RUN sed -i -e 's|http://archive.ubuntu.com/ubuntu/|https://archive.ubuntu.com/ubuntu/|g' \
        -e 's|http://security.ubuntu.com/ubuntu/|https://security.ubuntu.com/ubuntu/|g' /etc/apt/sources.list \
    && apt-get -o Acquire::Languages=none -o Acquire::Retries=1 -o Acquire::https::Timeout=15 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=1 -o Acquire::https::Timeout=15 \
        install -y --no-install-recommends --no-remove xdg-utils \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=1 -o Acquire::https::Timeout=15 \
        upgrade -y --no-install-recommends --no-remove \
    && rm -rf /var/lib/apt/lists/*

# Linux QQ and NapCat run prebuilt binaries. Kernel headers are only needed when compiling.
RUN apt-get purge -y linux-libc-dev

# Keep the ffmpeg and ffprobe commands used by NapCat on a maintained release.
# Remove only automatically installed dependencies orphaned by the replacement.
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
        amd64) ffmpeg_arch=linux64; checksum=1baa4ab43583a6c9882e7c7e61ed3bf16f8f09254c9a4265d616c30fe1fdf173 ;; \
        arm64) ffmpeg_arch=linuxarm64; checksum=4d1269102e02fc809d6564c8c914b955e8210c7cda4a0ae6abaa8601a6388c0f ;; \
        *) exit 1 ;; \
    esac; \
    work=$(mktemp -d); \
    archive="$work/ffmpeg.tar.xz"; \
    curl --fail --silent --show-error --location --retry 2 \
        "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n9.1-7-gb19b76de55-${ffmpeg_arch}-gpl-9.1.tar.xz" \
        -o "$archive"; \
    printf '%s  %s\n' "$checksum" "$archive" | sha256sum -c; \
    apt-get -s autoremove --purge > "$work/apt-before"; \
    apt-get purge -y --no-auto-remove ffmpeg libavcodec58 libavdevice58 libavfilter7 \
        libavformat58 libavutil56 libpostproc55 libswresample3 libswscale5 libchromaprint1; \
    apt-get -s autoremove --purge > "$work/apt-after"; \
    for phase in before after; do \
        awk '$1 == "Purg" {print $2}' "$work/apt-$phase" | LC_ALL=C sort -u > "$work/$phase"; \
    done; \
    tar -xJf "$archive" --no-same-owner --strip-components=2 -C /usr/bin \
        --wildcards '*/bin/ffmpeg' '*/bin/ffprobe'; \
    LC_ALL=C comm -13 "$work/before" "$work/after" > "$work/orphaned"; \
    xargs -r apt-get purge -y --no-auto-remove < "$work/orphaned"; \
    rm -f "$archive" "$work/apt-before" "$work/apt-after" "$work/before" "$work/after" "$work/orphaned"; \
    rmdir "$work"; \
    ffmpeg -version >/dev/null; \
    ffprobe -version >/dev/null
