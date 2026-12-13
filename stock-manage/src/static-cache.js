// HTML 必须实时更新：浏览器缓存旧页面会让新上线的 Tab / 脚本版本号不生效。
// 静态资源（JS/CSS/图片）保持默认可缓存，避免每次请求全量下载。
export function isHtmlFile(filePath) {
  return /\.html?$/i.test(filePath);
}

export function staticSetHeaders(res, filePath) {
  if (isHtmlFile(filePath)) res.setHeader('Cache-Control', 'no-store');
}
