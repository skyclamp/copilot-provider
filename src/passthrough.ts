import { buildResponseHeaders, describeError, getProxyContext } from './proxy.ts';
import { requestProduct } from './session.ts';
import type { RequestContext } from './types.ts';

// Proxies a request whose body is forwarded byte-for-byte to the same path
// upstream. Used for `/v1/images/*` (JSON or multipart), `/v1/systemone` and
// `/embeddings`.
export async function proxyPassthrough(ctx: RequestContext): Promise<Response> {
  const { req } = ctx;
  const path = new URL(req.url).pathname;
  try {
    const { apiBase, headers } = await getProxyContext(req);

    // Multipart edits carry their boundary in Content-Type, so keep the client's.
    const contentType = req.headers.get('content-type');
    if (contentType) headers['Content-Type'] = contentType;
    const accept = req.headers.get('accept');
    if (accept) headers.Accept = accept;

    console.log(`[proxy] ${path} client=${requestProduct(req)} content-type=${contentType?.split(';')[0]}`);
    const upstream = await fetch(`${apiBase}${path}`, {
      method: 'POST',
      headers,
      body: req.body,
      duplex: 'half',
      signal: req.signal,
    });

    const respHeaders = buildResponseHeaders(upstream);

    if (!upstream.ok) {
      const errorBody = await upstream.text();
      console.error(`[proxy] ${path} upstream ${upstream.status}: ${errorBody}`);
      return new Response(errorBody, { status: upstream.status, headers: respHeaders });
    }

    return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
  } catch (error) {
    console.error(`[proxy] ${path} error: ${describeError(error)}`);
    return new Response(
      JSON.stringify({ type: 'error', error: { type: 'proxy_error', message: describeError(error) } }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
