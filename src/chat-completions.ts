import { buildResponseHeaders, describeError, getProxyContext } from './proxy.ts';
import { requestProduct } from './session.ts';
import type { RequestContext } from './types.ts';

// Shaped like VS Code agent-mode chat requests.
const CHAT_INTENT = 'conversation-agent';

function isUserInitiated(body: string): boolean {
  try {
    const { messages } = JSON.parse(body) as { messages?: unknown };
    const last = Array.isArray(messages) ? messages.at(-1) : undefined;
    return !!last && typeof last === 'object' && (last as { role?: unknown }).role === 'user';
  } catch {
    return true;
  }
}

// The body is read only for X-Initiator detection and forwarded unchanged.
export async function proxyChatCompletions(ctx: RequestContext): Promise<Response> {
  const { req } = ctx;
  try {
    const { apiBase, headers } = await getProxyContext(req);

    const contentType = req.headers.get('content-type');
    if (contentType) headers['Content-Type'] = contentType;
    const accept = req.headers.get('accept');
    if (accept) headers.Accept = accept;

    const body = await req.text();
    headers['OpenAI-Intent'] = CHAT_INTENT;
    headers['X-Interaction-Type'] = CHAT_INTENT;
    headers['X-Initiator'] = isUserInitiated(body) ? 'user' : 'agent';

    console.log(`[proxy] /chat/completions client=${requestProduct(req)} initiator=${headers['X-Initiator']}`);
    const upstream = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers,
      body,
      signal: req.signal,
    });

    const respHeaders = buildResponseHeaders(upstream);

    if (!upstream.ok) {
      const errorBody = await upstream.text();
      console.error(`[proxy] /chat/completions upstream ${upstream.status}: ${errorBody}`);
      return new Response(errorBody, { status: upstream.status, headers: respHeaders });
    }

    return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
  } catch (error) {
    console.error(`[proxy] /chat/completions error: ${describeError(error)}`);
    return new Response(
      JSON.stringify({ type: 'error', error: { type: 'proxy_error', message: describeError(error) } }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
