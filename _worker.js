// Yours Truly · 寄信后端（Cloudflare Pages + KV）
// 作用：把加密后的信件存起来，生成短链接 /l/<32位ID>#k=<钥匙>
// 钥匙只在链接的 # 后面，不会发给服务器，所以这里存的只是“看不懂的密文”。

const MAX_BYTES = 8 * 1024 * 1024;          // 单封信最大 8MB
const SESSION_SECONDS = 60 * 60;            // 寄信凭证有效 1 小时
const LETTER_SECONDS = 60 * 60 * 24 * 365;  // 信件保存 1 年（想更久就改这个数字）

const ID_RE = /^[A-Za-z0-9_-]{32}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); // 43 字符
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // 1) 服务是否可用
      if (path === '/api/status') {
        return json({ ready: !!env.LETTERS });
      }

      // 2) 领取寄信凭证
      if (path === '/api/session' && request.method === 'POST') {
        if (!env.LETTERS) return json({ message: '寄信服务还没有配置完成。' }, 503);
        const token = randomToken();
        await env.LETTERS.put('s:' + token, '1', { expirationTtl: SESSION_SECONDS });
        return json({ token, expiresAt: Date.now() + SESSION_SECONDS * 1000 });
      }

      // 3) 存信
      if (path === '/api/letters' && request.method === 'POST') {
        if (!env.LETTERS) return json({ message: '寄信服务还没有配置完成。' }, 503);

        const auth = request.headers.get('authorization') || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        if (!TOKEN_RE.test(token) || !(await env.LETTERS.get('s:' + token))) {
          return json({ message: '寄信凭证已过期，请重试。' }, 401);
        }

        const id = request.headers.get('x-yt-submission') || '';
        if (!ID_RE.test(id)) return json({ message: '信件编号不正确。' }, 400);

        const declared = Number(request.headers.get('content-length') || 0);
        if (declared > MAX_BYTES) return json({ message: '这封信太大了，请换小一点的图片。' }, 413);

        const body = await request.arrayBuffer();
        if (body.byteLength > MAX_BYTES) return json({ message: '这封信太大了，请换小一点的图片。' }, 413);
        const head = new Uint8Array(body, 0, Math.min(4, body.byteLength));
        if (body.byteLength < 33 || head[0] !== 89 || head[1] !== 84 || head[2] !== 48 || head[3] !== 49) {
          return json({ message: '信件格式不正确。' }, 400);
        }

        // 同一个编号已经存在就不覆盖（重试时直接算成功）
        const existing = await env.LETTERS.get('l:' + id, { type: 'stream' });
        if (existing) {
          await existing.cancel();
          return json({ id });
        }
        await env.LETTERS.put('l:' + id, body, { expirationTtl: LETTER_SECONDS });
        return json({ id });
      }

      // 4) 取信
      const m = path.match(/^\/api\/letters\/([A-Za-z0-9_-]{32})$/);
      if (m && request.method === 'GET') {
        if (!env.LETTERS) return json({ message: '寄信服务还没有配置完成。' }, 503);
        const data = await env.LETTERS.get('l:' + m[1], { type: 'arrayBuffer' });
        if (!data) return json({ message: '没有找到这封信。' }, 404);
        return new Response(data, {
          headers: {
            'content-type': 'application/octet-stream',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      }

      if (path.startsWith('/api/')) return json({ message: '没有这个接口。' }, 404);

      // 5) 收信页面 /l/<ID> 也交给同一个网页程序
      if (/^\/l\/[A-Za-z0-9_-]{32}$/.test(path)) {
        return env.ASSETS.fetch(new Request(new URL('/', url).toString(), { method: 'GET', headers: request.headers }));
      }

      // 6) 其余一律是普通网页文件
      return env.ASSETS.fetch(request);
    } catch (e) {
      return json({ message: '服务暂时出了点问题，请稍后再试。' }, 500);
    }
  },
};
