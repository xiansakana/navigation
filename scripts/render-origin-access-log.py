#!/usr/bin/env python3
"""Remove credential-bearing URL components from Nginx's main access log."""
import re
import sys


MARKER = '# navigation-origin-access-log'
MAPPINGS = (
    MARKER,
    'map $request_uri $navigation_access_path {',
    '    default "-";',
    '    "~^(?<navigation_request_path>/[^?]*)" $navigation_request_path;',
    '}',
    'map $http_referer $navigation_access_referer {',
    '    default "-";',
    '    "~^(?<navigation_referer_origin>https?://[^/?#@[:space:]]+)(?:[/?#]|$)" $navigation_referer_origin;',
    '}',
    '',
)
FORMAT = re.compile(r"(?m)^([ \t]*)log_format[ \t]+main\b((?:[ \t\r\n]*'[^'\r\n]*')+)[ \t]*;")
REQUEST = '"$request"'
REFERER = '"$http_referer"'
SAFE_REQUEST = '"$request_method $navigation_access_path $server_protocol"'
SAFE_REFERER = '"$navigation_access_referer"'


def render(config):
    formats = list(FORMAT.finditer(config))
    if len(formats) != 1:
        raise ValueError('Expected a single main access log format')
    match = formats[0]
    indent, fields = match.groups()
    if re.search(r'\$(?:args\b|arg_\w+|query_string\b|request_uri\b)', fields):
        raise ValueError('Main access log contains additional query variables')
    mappings = '\n'.join(indent + line if line else '' for line in MAPPINGS)
    if MARKER in config:
        if mappings in config and SAFE_REQUEST in fields and SAFE_REFERER in fields and REQUEST not in fields and REFERER not in fields:
            return config
        raise ValueError('Managed access log format is inconsistent')
    if fields.count(REQUEST) != 1 or fields.count(REFERER) != 1:
        raise ValueError('Main access log format is not recognized')
    new_format = match.group().replace(REQUEST, SAFE_REQUEST).replace(REFERER, SAFE_REFERER)
    return config[:match.start()] + mappings + new_format + config[match.end():]


if __name__ == '__main__':
    try:
        sys.stdout.write(render(sys.stdin.read()))
    except ValueError as error:
        sys.exit(str(error))
