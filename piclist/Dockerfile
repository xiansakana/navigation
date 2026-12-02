FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS base
RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
    && apk upgrade --no-cache \
    && apk add --no-cache --upgrade --repository https://dl-cdn.alpinelinux.org/alpine/v3.24/main 'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
        'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32'

FROM base AS dependencies
WORKDIR /opt/navigation-piclist
COPY package.json pnpm-lock.yaml ./
RUN npm_config_registry=https://registry.npmmirror.com \
    npx --yes pnpm@12.21.0 install --prod --frozen-lockfile --ignore-scripts

FROM base
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --from=dependencies /opt/navigation-piclist /opt/navigation-piclist

WORKDIR /root/.piclist
EXPOSE 36677

ENTRYPOINT ["/opt/navigation-piclist/node_modules/.bin/picgo-server"]
