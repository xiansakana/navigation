#!/usr/bin/env python3
"""Render an Nginx HTTP include from the official Cloudflare IP API response."""
import ipaddress
import json
import sys


def trusted_networks(payload):
    if payload['success'] is not True:
        raise ValueError('Cloudflare did not return a successful IP list')
    trusted = []
    for version in (4, 6):
        cidrs = payload['result']['ipv%d_cidrs' % version]
        if not isinstance(cidrs, list) or not cidrs:
            raise ValueError('Missing Cloudflare IPv%d ranges' % version)
        networks = [ipaddress.ip_network(cidr) for cidr in cidrs]
        if any(net.version != version or not net.network_address.is_global
               or not net.broadcast_address.is_global for net in networks):
            raise ValueError('Invalid Cloudflare IPv%d range' % version)
        trusted.extend(ipaddress.collapse_addresses(networks))
    return trusted


def render(payload, peer_log=False):
    trusted = trusted_networks(payload)
    if peer_log:
        lines = [
            '# Classify the TCP peer before the Real IP module rewrites the client address.',
            'geo $realip_remote_addr $navigation_origin_peer {',
            '    default direct;',
            '    127.0.0.0/8 loopback;',
            '    ::1/128 loopback;',
        ]
        lines.extend('    %s cloudflare;' % net for net in trusted)
        lines.extend([
            '}',
            'map $https $navigation_log_origin_https { default 0; on 1; }',
            'map $request_method $navigation_origin_method {',
            '    default other;',
            '    GET read;',
            '    HEAD read;',
            '    OPTIONS read;',
            '}',
            "log_format navigation_origin_peer '$time_iso8601 $server_name $navigation_origin_peer $navigation_origin_method $status';",
            'access_log /var/log/nginx/navigation-origin-peers.log navigation_origin_peer if=$navigation_log_origin_https;',
        ])
        return '\n'.join(lines) + '\n'
    lines = ['# Cloudflare public HTTP proxy ranges from https://api.cloudflare.com/client/v4/ips',
             'real_ip_header CF-Connecting-IP;', 'real_ip_recursive off;']
    lines.extend('set_real_ip_from %s;' % net for net in trusted)
    return '\n'.join(lines) + '\n'


if __name__ == '__main__':
    if sys.argv[1:] not in ([], ['--peer-log']):
        sys.exit('Usage: render-cloudflare-real-ip.py [--peer-log]')
    try:
        sys.stdout.write(render(json.load(sys.stdin), peer_log=bool(sys.argv[1:])))
    except (KeyError, TypeError, ValueError) as error:
        sys.exit('Cloudflare IP list rejected: %s' % error)
