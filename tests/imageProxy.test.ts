import assert from 'node:assert/strict';
import test from 'node:test';
import { isProxyableImage, proxiedImage } from '../server/common/imageProxy';

// OWNER 4 Dec: "app mai images v jldi ni aa raha". Row photos go through our own origin so a card fetches one
// warm connection with an immutable cache instead of a cold TLS handshake per publisher CDN.
test('image proxy: publisher photos are rewritten to our own origin', () => {
  const out = proxiedImage('https://m.media-amazon.com/images/I/71abc.jpg', 520);
  assert.match(out, /^https:\/\/www\.try1second\.com\/api\/img\?u=/);
  assert.match(out, /&w=520$/);
  assert.ok(decodeURIComponent(out).includes('m.media-amazon.com/images/I/71abc.jpg'));
});

test('image proxy: never proxies what it must not, and never double-proxies', () => {
  assert.equal(proxiedImage(''), '');
  assert.equal(proxiedImage('/uploads/local.jpg'), '/uploads/local.jpg');
  assert.equal(proxiedImage('http://127.0.0.1:8080/a.png'), 'http://127.0.0.1:8080/a.png');
  assert.equal(proxiedImage('http://192.168.1.9/a.png'), 'http://192.168.1.9/a.png');
  assert.equal(proxiedImage('http://169.254.169.254/latest/meta-data'), 'http://169.254.169.254/latest/meta-data');
  const once = proxiedImage('https://cdn.example.com/a.jpg', 300);
  assert.equal(proxiedImage(once, 300), once, 'an already-proxied url is left alone');
  assert.equal(isProxyableImage('javascript:alert(1)'), false);
});
