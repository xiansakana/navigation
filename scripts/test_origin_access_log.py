import runpy
import unittest
from pathlib import Path


render = runpy.run_path(str(Path(__file__).with_name('render-origin-access-log.py')))['render']
BASE = """http {
    log_format  main  '$remote_addr - $remote_user [$time_local] "$request" '
                      '$status $body_bytes_sent "$http_referer" '
                      '"$http_user_agent" "$http_x_forwarded_for"';
    access_log  /var/log/nginx/access.log  main;
}
"""


class OriginAccessLogTest(unittest.TestCase):
    def test_redacts_the_request_and_referrer_without_changing_the_log_destination(self):
        result = render(BASE)
        self.assertIn('"$request_method $navigation_access_path $server_protocol"', result)
        self.assertIn('"$navigation_access_referer"', result)
        self.assertNotIn('"$request"', result)
        self.assertNotIn('"$http_referer"', result)
        self.assertIn('access_log  /var/log/nginx/access.log  main;', result)
        self.assertEqual(render(result), result)

    def test_rejects_an_ambiguous_or_incompletely_redacted_format(self):
        for config in (BASE + BASE, BASE.replace('$status', '$status $args'),
                       render(BASE).replace('$navigation_access_path', '$request_uri')):
            with self.subTest(config=config), self.assertRaises(ValueError):
                render(config)


if __name__ == '__main__':
    unittest.main()
