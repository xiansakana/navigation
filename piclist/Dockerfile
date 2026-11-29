FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

WORKDIR /opt/navigation-piclist
COPY package.json package-lock.json ./
RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
    && apk upgrade --no-cache \
    && npm ci --omit=dev --engine-strict --no-audit --no-fund

WORKDIR /root/.piclist
EXPOSE 36677

ENTRYPOINT ["/opt/navigation-piclist/node_modules/.bin/picgo-server"]
