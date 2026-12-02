FROM golang:1.27.4-alpine3.24@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS builder

RUN apk add --no-cache git gcc musl-dev
WORKDIR /src
RUN git init -q \
    && git fetch --depth=1 https://github.com/siyuan-note/siyuan.git refs/tags/v3.8.12 \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = c901a60323f3ad22867145f16ace0cface627b5a

COPY go-dependencies.patch /tmp/go-dependencies.patch
RUN git apply --unidiff-zero /tmp/go-dependencies.patch

WORKDIR /src/kernel
ENV GOTOOLCHAIN=local CGO_ENABLED=1
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go build -p=3 -mod=readonly -buildvcs=false -trimpath -tags 'fts5 sqlcipher' \
        -ldflags='-s -w -linkmode=external -extldflags=-static' -o /out/kernel . \
    && go build -p=3 -mod=readonly -buildvcs=false -trimpath \
        -ldflags='-s -w -linkmode=external' -o /out/siyuan-ocr ./ocr/cmd/ocr-worker \
    && ldd /out/siyuan-ocr

FROM b3log/siyuan:v3.8.12@sha256:3e1b65ce633e437fed4ed440367d0dc316039b02d4554a47bdda16790b6a973d
ARG TARGETARCH

COPY --from=builder --chmod=755 /out/kernel /opt/siyuan/kernel
COPY --from=builder --chmod=755 /out/siyuan-ocr /opt/siyuan/stage/ocr/runtime/linux-${TARGETARCH}/siyuan-ocr

RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
    && apk upgrade --no-cache musl musl-utils zlib \
    && apk add --no-cache --upgrade --repository https://dl-cdn.alpinelinux.org/alpine/v3.24/main 'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
        'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
    && test "$(apk version -t "$(apk info -v musl | sed 's/^musl-//')" 1.2.6-r3)" != '<' \
    && test "$(apk version -t "$(apk info -v zlib | sed 's/^zlib-//')" 1.3.2-r1)" != '<'
