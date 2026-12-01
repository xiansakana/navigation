#!/usr/bin/env python3
"""Render an Nginx HTTP include from the official Cloudflare IP API response."""
import ipaddress
import json
import sys


def render(payload):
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
    lines = ['# Cloudflare public HTTP proxy ranges from https://api.cloudflare.com/client/v4/ips',
             'real_ip_header CF-Connecting-IP;', 'real_ip_recursive off;']
    lines.extend('set_real_ip_from %s;' % net for net in trusted)
    return '\n'.join(lines) + '\n'


if __name__ == '__main__':
    try:
        sys.stdout.write(render(json.load(sys.stdin)))
    except (KeyError, TypeError, ValueError) as error:
        sys.exit('Cloudflare IP list rejected: %s' % error)
