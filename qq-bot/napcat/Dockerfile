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
