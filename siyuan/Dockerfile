FROM b3log/siyuan:v3.8.12@sha256:3e1b65ce633e437fed4ed440367d0dc316039b02d4554a47bdda16790b6a973d

RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
    && apk upgrade --no-cache musl musl-utils zlib \
    && apk add --no-cache --upgrade --repository https://dl-cdn.alpinelinux.org/alpine/v3.24/main 'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
        'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
    && test "$(apk version -t "$(apk info -v musl | sed 's/^musl-//')" 1.2.6-r3)" != '<' \
    && test "$(apk version -t "$(apk info -v zlib | sed 's/^zlib-//')" 1.3.2-r1)" != '<'
