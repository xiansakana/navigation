FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a

RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
    && npm config set registry https://registry.npmmirror.com \
    && npm install -g piclist@2.4.2

WORKDIR /root/.piclist
EXPOSE 36677

ENTRYPOINT ["picgo-server"]
