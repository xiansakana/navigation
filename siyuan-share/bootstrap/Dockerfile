ARG SHARE_BASE_IMAGE
FROM ${SHARE_BASE_IMAGE}

COPY patch-admin-bootstrap.php /tmp/patch-admin-bootstrap.php
RUN php /tmp/patch-admin-bootstrap.php /var/www/html/index.php \
    && php -l /var/www/html/index.php \
    && rm /tmp/patch-admin-bootstrap.php
