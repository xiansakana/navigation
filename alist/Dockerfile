FROM xhofe/alist:v3.66.0@sha256:afa909f81817770520df07515287eb3df3d4e3c6631ca28b02cbae8499149b39 AS upstream
FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
    && apk upgrade --no-cache \
    && apk add --no-cache bash ca-certificates su-exec tzdata \
    && apk add --no-cache --upgrade --repository https://dl-cdn.alpinelinux.org/alpine/v3.24/main 'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
        'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32'

WORKDIR /opt/alist/
COPY --from=upstream /opt/alist/alist ./
COPY --from=upstream /entrypoint.sh /entrypoint.sh
RUN /entrypoint.sh version

ENV PUID=0 PGID=0 UMASK=022 RUN_ARIA2=false
VOLUME /opt/alist/data/
EXPOSE 5244 5245
CMD ["/entrypoint.sh"]
