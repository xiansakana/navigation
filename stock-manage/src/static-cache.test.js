import test from 'node:test';
import assert from 'node:assert/strict';
import { isHtmlFile, staticSetHeaders } from './static-cache.js';

test('HTML 文件被识别且设置为 no-store', () => {
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; } };
  for (const file of ['index.html', 'quant/index.html', 'backtest/index.htm', 'C:\\public\\index.html']) {
    assert.equal(isHtmlFile(file), true, file);
    staticSetHeaders(res, file);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  }
});

test('静态资源不设置 no-store，保留浏览器缓存能力', () => {
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value; } };
  for (const file of ['app.js', 'style.css', 'vendor/echarts.min.js', 'data.js', 'logo.png']) {
    assert.equal(isHtmlFile(file), false, file);
    staticSetHeaders(res, file);
    assert.equal(res.headers['Cache-Control'], undefined);
  }
});
