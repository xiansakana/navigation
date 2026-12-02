ARG SHARE_BASE_IMAGE
FROM ${SHARE_BASE_IMAGE}

RUN apk add --no-cache --upgrade --repository https://dl-cdn.alpinelinux.org/alpine/v3.24/main \
    'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' 'openssl>=3.5.10-r0' \
        'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32'

COPY patch-admin-bootstrap.php /tmp/patch-admin-bootstrap.php
RUN php /tmp/patch-admin-bootstrap.php /var/www/html/index.php \
    && php -l /var/www/html/index.php \
    && rm /tmp/patch-admin-bootstrap.php
